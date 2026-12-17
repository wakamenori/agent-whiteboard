import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createConnection, type AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ZodError } from 'zod';
import { createWhiteboardServer } from '../../src/server/app';
import { acquireDataDirLock } from '../../src/server/runtime';
import { BoardStore } from '../../src/server/store';
import {
  BoardDocumentSchema,
  BoardStateResponseSchema,
  getBoardRevision,
  WsServerMessageSchema,
  type BoardDocument,
  type BoardSummary,
  type WsClientMessage,
  type WsServerMessage,
} from '../../src/shared';
import { connector, sticky } from '../shared/helpers';
import { makeTempDir, startTestServer } from './helpers';

const MISSING_ID = 'board_missing';

interface TestApiBody {
  ok?: boolean;
  version?: string;
  focusedBoardId?: string | null;
  board: BoardDocument;
  boards?: BoardSummary[];
  selectedIds?: string[];
  createdIds?: string[];
  deletedIds?: string[];
  deleted?: boolean;
  error?: string;
  code?: string;
  operationIndex?: number;
}

async function call<T = TestApiBody>(
  url: string,
  method: string,
  pathname: string,
  body?: unknown,
) {
  const response = await fetch(`${url}${pathname}`, {
    method,
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function createBoard(url: string, input: object = { title: 'Test' }): Promise<BoardDocument> {
  const { status, body } = await call(url, 'POST', '/api/boards', input);
  expect(status).toBe(201);
  return BoardDocumentSchema.parse(body.board);
}

/** `fetch` does not allow setting `Host`. */
function statusWithHeaders(
  url: string,
  headers: Record<string, string>,
): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    request(`${url}/api/boards`, { headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on('error', reject)
      .end();
  });
}

async function connectClient(url: string) {
  const socket = new WebSocket(`${url.replace('http', 'ws')}/ws`);
  const messages: WsServerMessage[] = [];
  socket.on('message', (data) => {
    const raw = Buffer.isBuffer(data)
      ? data.toString('utf8')
      : Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : Buffer.from(data).toString('utf8');
    messages.push(WsServerMessageSchema.parse(JSON.parse(raw)));
  });
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  onTestFinished(() => socket.terminate());
  return {
    socket,
    messages,
    send: (message: WsClientMessage) => socket.send(JSON.stringify(message)),
    /** The server handles a socket's messages in order, so after the pong it has handled everything sent before. */
    sync: () =>
      new Promise<void>((resolve) => {
        socket.once('pong', () => resolve());
        socket.ping();
      }),
  };
}

describe('BoardStore', () => {
  it('persists one file per board and leaves no temp files', async () => {
    const dataDir = await makeTempDir();
    const store = new BoardStore(dataDir);
    const board = await store.create({ title: 'Plan', project: 'alpha' });
    const result = await store.applyOperations(board.id, [sticky('a')]);

    expect(await readdir(path.join(dataDir, 'boards'))).toEqual([`${board.id}.json`]);
    const stored: unknown = JSON.parse(
      await readFile(path.join(dataDir, 'boards', `${board.id}.json`), 'utf8'),
    );
    expect(BoardDocumentSchema.parse(stored)).toEqual(result?.board);
    expect(await new BoardStore(dataDir).get(board.id)).toEqual(result?.board);
  });

  it('keeps every one of many concurrent updates', async () => {
    const store = new BoardStore(await makeTempDir());
    const { id } = await store.create({ title: 'Busy' });
    const elementIds = Array.from({ length: 40 }, (_, index) => `e${index}`);

    await Promise.all([
      ...elementIds.map((elementId) => store.applyOperations(id, [sticky(elementId)])),
      store.updateMeta(id, { title: 'Renamed' }),
    ]);

    const board = await store.get(id);
    expect(Object.keys(board?.elements ?? {})).toEqual(elementIds);
    expect(board?.title).toBe('Renamed');
  });

  it('leaves the board unchanged and usable after a rejected batch', async () => {
    const store = new BoardStore(await makeTempDir());
    const { id } = await store.create({ title: 'Test' });
    const rejected = store.applyOperations(id, [sticky('a'), { op: 'delete', id: 'missing' }]);
    const accepted = store.applyOperations(id, [sticky('b')]);

    await expect(rejected).rejects.toMatchObject({ code: 'NOT_FOUND', operationIndex: 1 });
    expect(Object.keys((await accepted)?.board.elements ?? {})).toEqual(['b']);
  });

  it('never writes a board that it could not read back', async () => {
    const store = new BoardStore(await makeTempDir());
    const { id } = await store.create({ title: 'Test' });
    const huge = { x: 0, y: 0, width: Number.MAX_VALUE, height: 10 };
    // Five elements make three columns, and the third one starts at Infinity, which JSON stores as null.
    const overflow = store.applyOperations(id, [
      ...['a', 'b', 'c', 'd', 'e'].map((elementId) => sticky(elementId, huge)),
      { op: 'layout', mode: 'grid' },
    ]);

    await expect(overflow).rejects.toThrow(ZodError);
    expect((await store.get(id))?.elements).toEqual({});
  });

  it.each(['../escape', '..', 'a/b', 'a\\b', 'a.b', '', '.hidden'])(
    'rejects the unsafe id %j',
    async (id) => {
      const dataDir = await makeTempDir();
      await writeFile(path.join(dataDir, 'escape.json'), '{}');
      const store = new BoardStore(dataDir);

      await expect(store.get(id)).rejects.toThrow('invalid board id');
      await expect(store.applyOperations(id, [sticky('a')])).rejects.toThrow('invalid board id');
      await expect(store.delete(id)).rejects.toThrow('invalid board id');
      expect(await readdir(dataDir)).toEqual(['escape.json']);
    },
  );

  it('does not treat an id that differs only in case as the same board', async () => {
    const store = new BoardStore(await makeTempDir());
    const { id } = await store.create({ title: 'Test' });

    expect(await store.get(id.toUpperCase())).toBeNull();
    expect(await store.delete(id.toUpperCase())).toBe(false);
    expect(await store.get(id)).not.toBeNull();
  });

  it('lists the other boards when one file is corrupt, and can delete the corrupt one', async () => {
    const dataDir = await makeTempDir();
    const store = new BoardStore(dataDir);
    const { id } = await store.create({ title: 'Good' });
    await writeFile(path.join(dataDir, 'boards', 'bad.json'), '{"version":1');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());

    expect((await store.list()).map((board) => board.id)).toEqual([id]);
    expect(log).toHaveBeenCalledOnce();
    await expect(store.get('bad')).rejects.toThrow('not a valid board');
    expect(await store.delete('bad')).toBe(true);
  });
});

describe('REST API', () => {
  it('creates, reads, lists, renames and deletes boards', async () => {
    const { url } = await startTestServer();
    expect(await call(url, 'GET', '/api/health')).toEqual({
      status: 200,
      body: { ok: true, version: '0.1.0', focusedBoardId: null },
    });
    expect((await call(url, 'GET', '/api/boards')).body).toEqual({
      boards: [],
      focusedBoardId: null,
    });

    const created = await call(url, 'POST', '/api/boards', { title: 'Plan', project: 'alpha' });
    const { id } = created.body.board;
    expect(created).toMatchObject({ status: 201, body: { url: `${url}/b/${id}` } });
    await createBoard(url, { title: 'Other', project: 'beta' });

    expect((await call(url, 'GET', '/api/boards')).body.boards).toHaveLength(2);
    const filtered = await call(url, 'GET', '/api/boards?project=alpha');
    expect(filtered.body.boards).toMatchObject([
      { id, title: 'Plan', project: 'alpha', elementCount: 0 },
    ]);

    expect(await call(url, 'PATCH', `/api/boards/${id}`, { title: 'Plan B' })).toMatchObject({
      status: 200,
      body: {
        board: { id, title: 'Plan B', project: 'alpha' },
        previousBoard: { id, title: 'Plan', project: 'alpha' },
      },
    });
    const read = await call(url, 'GET', `/api/boards/${id}`);
    expect(BoardStateResponseSchema.parse(read.body)).toMatchObject({
      board: { title: 'Plan B' },
      selectedIds: [],
    });

    expect(await call(url, 'DELETE', `/api/boards/${id}`)).toEqual({
      status: 200,
      body: { deleted: true, id },
    });
    expect((await call(url, 'GET', `/api/boards/${id}`)).status).toBe(404);
  });

  it('applies operations and reports created and deleted ids', async () => {
    const { url } = await startTestServer();
    const { id } = await createBoard(url);
    const operations = `/api/boards/${id}/operations`;

    const added = await call(url, 'POST', operations, {
      operations: [sticky('a'), sticky('b'), connector('c', 'a', 'b')],
    });
    expect(added).toMatchObject({
      status: 200,
      body: { createdIds: ['a', 'b', 'c'], deletedIds: [] },
    });
    const removed = await call(url, 'POST', operations, {
      operations: [{ op: 'delete', id: 'a' }],
    });
    expect(removed.body.deletedIds).toEqual(['a', 'c']);
    expect(Object.keys(removed.body.board.elements)).toEqual(['b']);
  });

  it('maps rejected operations to 404 or 400 with the failing index', async () => {
    const { url } = await startTestServer();
    const { id } = await createBoard(url);
    const operations = `/api/boards/${id}/operations`;

    const missing = await call(url, 'POST', operations, {
      operations: [sticky('a'), { op: 'delete', id: 'zzz' }],
    });
    expect(missing).toEqual({
      status: 404,
      body: {
        error: expect.stringContaining('"zzz" does not exist'),
        code: 'NOT_FOUND',
        operationIndex: 1,
      },
    });
    const invalid = await call(url, 'POST', operations, {
      operations: [sticky('a'), { op: 'update', id: 'a', patch: { title: 'no' } }],
    });
    expect(invalid).toMatchObject({ status: 400, body: { code: 'INVALID', operationIndex: 1 } });
    expect((await call(url, 'GET', `/api/boards/${id}`)).body.board.elements).toEqual({});
  });

  it('rejects invalid input with 400', async () => {
    const { url } = await startTestServer();
    const { id } = await createBoard(url);
    const invalid: [string, string, unknown][] = [
      ['POST', '/api/boards', {}],
      ['POST', '/api/boards', { title: '  ' }],
      ['POST', '/api/boards', { title: 'x', unknown: 1 }],
      ['POST', '/api/boards', '{not json'],
      ['PATCH', `/api/boards/${id}`, {}],
      ['PATCH', `/api/boards/${id}`, { elements: {} }],
      ['POST', `/api/boards/${id}/operations`, [sticky('a')]],
      ['POST', `/api/boards/${id}/operations`, { operations: [] }],
      ['POST', `/api/boards/${id}/operations`, { operations: [sticky('a', { colour: 'red' })] }],
      ['GET', '/api/boards/..%2F..%2Fsecret', undefined],
      ['DELETE', '/api/boards/..%2F..%2Fsecret', undefined],
      ['GET', '/api/boards/%zz', undefined],
    ];
    for (const [method, pathname, body] of invalid) {
      const response = await call(url, method, pathname, body);
      expect({ input: [method, pathname, body], ...response }).toMatchObject({
        status: 400,
        body: { error: expect.any(String) },
      });
    }
  });

  it('returns 404 for missing boards and unknown routes', async () => {
    const { url } = await startTestServer();
    const missing: [string, string, unknown][] = [
      ['GET', `/api/boards/${MISSING_ID}`, undefined],
      ['PATCH', `/api/boards/${MISSING_ID}`, { title: 'x' }],
      ['POST', `/api/boards/${MISSING_ID}/operations`, { operations: [sticky('a')] }],
      ['DELETE', `/api/boards/${MISSING_ID}`, undefined],
      ['GET', '/api/boards/focused', undefined],
      ['GET', '/api/nope', undefined],
      ['PUT', '/api/boards', undefined],
    ];
    for (const [method, pathname, body] of missing) {
      const response = await call(url, method, pathname, body);
      expect({ method, pathname, ...response }).toMatchObject({
        status: 404,
        body: { error: expect.any(String) },
      });
    }
  });

  it('answers an oversized body with 413', async () => {
    const { url } = await startTestServer();
    const response = await call(url, 'POST', '/api/boards', {
      title: 'x'.repeat(11 * 1024 * 1024),
    });
    expect(response.status).toBe(413);
  });

  it('refuses requests from other sites', async () => {
    const { url, port } = await startTestServer();
    expect(await statusWithHeaders(url, { origin: 'https://evil.example' })).toBe(403);
    expect(await statusWithHeaders(url, { origin: 'null' })).toBe(403);
    expect(await statusWithHeaders(url, { host: `evil.example:${port}` })).toBe(403);
    expect(await statusWithHeaders(url, { origin: 'http://localhost:5173' })).toBe(200);

    const socket = new WebSocket(`${url.replace('http', 'ws')}/ws`, {
      origin: 'https://evil.example',
    });
    await expect(
      new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject)),
    ).rejects.toThrow('403');
  });

  it('rejects when the port is already in use', async () => {
    const { port } = await startTestServer();
    await expect(
      createWhiteboardServer({ port, dataDir: await makeTempDir() }),
    ).rejects.toMatchObject({
      code: 'EADDRINUSE',
    });
  });
});

describe('WebSocket', () => {
  it('broadcasts board updates and deletion to subscribers of that board only', async () => {
    const { url } = await startTestServer();
    const board = await createBoard(url);
    const other = await createBoard(url);
    const subscriber = await connectClient(url);
    const bystander = await connectClient(url);
    subscriber.send({ type: 'subscribe', boardId: board.id });
    bystander.send({ type: 'subscribe', boardId: other.id });
    await Promise.all([subscriber.sync(), bystander.sync()]);

    const applied = await call(url, 'POST', `/api/boards/${board.id}/operations`, {
      operations: [sticky('a')],
    });
    const renamed = await call(url, 'PATCH', `/api/boards/${board.id}`, { title: 'New' });
    await call(url, 'DELETE', `/api/boards/${board.id}`);
    await Promise.all([subscriber.sync(), bystander.sync()]);

    expect(subscriber.messages).toEqual([
      { type: 'board:updated', board: applied.body.board },
      { type: 'board:updated', board: renamed.body.board },
      { type: 'board:deleted', boardId: board.id },
    ]);
    expect(bystander.messages).toEqual([]);
  });

  it('shares the selection with other clients, later subscribers and the API', async () => {
    const { url } = await startTestServer();
    const { id } = await createBoard(url);
    await call(url, 'POST', `/api/boards/${id}/operations`, {
      operations: [sticky('a'), sticky('b')],
    });
    const selecting = await connectClient(url);
    const watching = await connectClient(url);
    for (const client of [selecting, watching]) {
      client.send({ type: 'subscribe', boardId: id });
      await client.sync();
    }
    selecting.send({ type: 'selection', boardId: id, selectedIds: ['a', 'b'] });
    await selecting.sync();
    await watching.sync();
    const late = await connectClient(url);
    late.send({ type: 'subscribe', boardId: id });
    await late.sync();

    const expected = { type: 'selection:updated', boardId: id, selectedIds: ['a', 'b'] };
    expect(watching.messages).toEqual([expected]);
    expect(late.messages).toEqual([expected]);
    expect(selecting.messages).toEqual([]);
    expect((await call(url, 'GET', `/api/boards/${id}`)).body.selectedIds).toEqual(['a', 'b']);

    await call(url, 'POST', `/api/boards/${id}/operations`, {
      operations: [{ op: 'delete', id: 'a' }],
    });
    expect((await call(url, 'GET', `/api/boards/${id}`)).body.selectedIds).toEqual(['b']);
  });

  it('serves the focused board until it is deleted', async () => {
    const { url } = await startTestServer();
    const board = await createBoard(url);
    await call(url, 'POST', `/api/boards/${board.id}/operations`, { operations: [sticky('a')] });
    const client = await connectClient(url);
    client.send({ type: 'focus', boardId: board.id });
    client.send({ type: 'selection', boardId: board.id, selectedIds: ['a'] });
    await client.sync();

    expect(await call(url, 'GET', '/api/boards/focused')).toMatchObject({
      status: 200,
      body: { board: { id: board.id }, selectedIds: ['a'] },
    });
    expect((await call(url, 'GET', '/api/boards')).body.focusedBoardId).toBe(board.id);

    await call(url, 'DELETE', `/api/boards/${board.id}`);
    expect((await call(url, 'GET', '/api/boards/focused')).status).toBe(404);
    expect((await call(url, 'GET', '/api/health')).body.focusedBoardId).toBeNull();
  });

  it('survives invalid messages', async () => {
    const { url } = await startTestServer();
    const { id } = await createBoard(url);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const client = await connectClient(url);
    client.socket.send('{not json');
    client.socket.send(JSON.stringify({ type: 'focus', boardId: '../x' }));
    client.send({ type: 'focus', boardId: id });
    await client.sync();

    expect(log).toHaveBeenCalledTimes(2);
    expect((await call(url, 'GET', '/api/health')).body.focusedBoardId).toBe(id);
  });

  it('broadcasts external board file edits and deletions (e.g. cloud sync) to subscribers', async () => {
    const { url, dataDir } = await startTestServer();
    const board = await createBoard(url);
    const subscriber = await connectClient(url);
    subscriber.send({ type: 'subscribe', boardId: board.id });
    await subscriber.sync();

    const file = path.join(dataDir, 'boards', `${board.id}.json`);
    const synced = {
      ...board,
      title: 'Synced from another Mac',
      updatedAt: '2099-01-01T00:00:00.000Z',
    };
    await writeFile(file, JSON.stringify(synced, null, 2));
    await vi.waitFor(() => {
      expect(subscriber.messages).toContainEqual({ type: 'board:updated', board: synced });
    }, 3000);

    await rm(file);
    await vi.waitFor(() => {
      expect(subscriber.messages).toContainEqual({ type: 'board:deleted', boardId: board.id });
    }, 3000);
  });
});

describe('static files', () => {
  it('serves the web build with a fallback to index.html for client routes', async () => {
    const root = await makeTempDir();
    const webDistDir = path.join(root, 'web');
    await mkdir(path.join(webDistDir, 'assets'), { recursive: true });
    await writeFile(path.join(root, 'secret.txt'), 'secret');
    await writeFile(path.join(webDistDir, 'index.html'), '<title>wb</title>');
    await writeFile(path.join(webDistDir, 'assets', 'app.js'), 'export {}');
    const { url } = await startTestServer(webDistDir);

    for (const pathname of ['/', '/b/board_x']) {
      const response = await fetch(`${url}${pathname}`);
      expect([response.status, await response.text()]).toEqual([200, '<title>wb</title>']);
    }
    const script = await fetch(`${url}/assets/app.js`);
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(`${url}/assets/old.js`)).status).toBe(404);
    expect((await fetch(`${url}/..%2Fsecret.txt`)).status).toBe(404);
  });

  it('explains how to build the web UI when it is missing', async () => {
    const { url } = await startTestServer(path.join(await makeTempDir(), 'none'));
    const response = await fetch(`${url}/b/board_x`);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('pnpm build');
  });
});

describe('port fallback', () => {
  it('falls back to a free port when allowPortFallback is enabled', async () => {
    const occupied = createServer((_req, res) => res.end('busy'));
    await new Promise<void>((resolve) => occupied.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void occupied.close());
    const busyPort = (occupied.address() as AddressInfo).port;

    await expect(
      createWhiteboardServer({ port: busyPort, dataDir: await makeTempDir() }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });

    const server = await createWhiteboardServer({
      port: busyPort,
      allowPortFallback: true,
      dataDir: await makeTempDir(),
    });
    onTestFinished(() => server.close());
    expect(server.port).not.toBe(busyPort);
    expect((await call(server.url, 'GET', '/api/health')).status).toBe(200);
  });
});

describe('dataDir lifetime lock and revision compatibility', () => {
  it('prevents two servers from opening the same dataDir concurrently and releases on close', async () => {
    const dataDir = await makeTempDir();
    const first = await createWhiteboardServer({ port: 0, dataDir });
    let firstOpen = true;
    onTestFinished(async () => {
      if (firstOpen) await first.close();
    });

    await expect(createWhiteboardServer({ port: 0, dataDir })).rejects.toThrow(
      /already locked by running server/,
    );

    await first.close();
    firstOpen = false;

    const second = await createWhiteboardServer({ port: 0, dataDir });
    onTestFinished(() => second.close());
    expect((await call(second.url, 'GET', '/api/health')).status).toBe(200);
  });

  it('recovers from a stale boards.lock left by a dead process, even under PID reuse or 6 concurrent starters', async () => {
    const dataDir = await makeTempDir();
    // Simulate PID reuse: `process.pid` IS alive, while `lockPort: 1` has no active beacon for `token`.
    await writeFile(
      path.join(dataDir, 'boards.lock'),
      JSON.stringify({ pid: process.pid, token: 'crashed_token', lockPort: 1, acquiredAt: 1 }),
    );

    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () => acquireDataDirLock(dataDir)),
    );
    const winners = attempts.filter(
      (res): res is PromiseFulfilledResult<() => Promise<void>> => res.status === 'fulfilled',
    );
    const losers = attempts.filter(
      (res): res is PromiseRejectedResult => res.status === 'rejected',
    );
    onTestFinished(async () => {
      for (const winner of winners) await winner.value();
    });

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(5);
    for (const loser of losers) {
      expect(String(loser.reason)).toMatch(/already locked by running server/);
    }

    await winners[0]!.value();
    const server = await createWhiteboardServer({ port: 0, dataDir });
    onTestFinished(() => server.close());
    expect((await call(server.url, 'GET', '/api/health')).status).toBe(200);
  });

  it('reads legacy v1 board files without revision and increments revision monotonically on writes', async () => {
    const dataDir = await makeTempDir();
    await mkdir(path.join(dataDir, 'boards'), { recursive: true });
    const legacyFile = path.join(dataDir, 'boards', 'board_legacy1.json');
    const legacyJson = {
      version: 1,
      id: 'board_legacy1',
      title: 'Legacy Board',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2099-01-01T00:00:00.000Z',
      elements: {},
    };
    await writeFile(legacyFile, JSON.stringify(legacyJson, null, 2));

    const server = await createWhiteboardServer({ port: 0, dataDir });
    onTestFinished(() => server.close());

    const loaded = (await call(server.url, 'GET', '/api/boards/board_legacy1')).body.board;
    expect(loaded.revision).toBeUndefined();
    expect(getBoardRevision(loaded)).toBe(1);

    const afterOps = (
      await call(server.url, 'POST', '/api/boards/board_legacy1/operations', {
        operations: [sticky('s1')],
      })
    ).body.board;
    expect(afterOps.revision).toBe(2);

    const afterPatch = (
      await call(server.url, 'PATCH', '/api/boards/board_legacy1', { title: 'Upgraded' })
    ).body.board;
    expect(afterPatch.revision).toBe(3);
  });

  it('broadcasts external board file edits even when updatedAt moves backward and revision is unchanged', async () => {
    const { url, dataDir } = await startTestServer();
    const board = await createBoard(url);
    const subscriber = await connectClient(url);
    subscriber.send({ type: 'subscribe', boardId: board.id });
    await subscriber.sync();

    const file = path.join(dataDir, 'boards', `${board.id}.json`);
    const olderClockEdit = {
      ...board,
      title: 'Edited With Older Clock',
      updatedAt: '2020-01-01T00:00:00.000Z',
    };
    await writeFile(file, JSON.stringify(olderClockEdit, null, 2));
    await vi.waitFor(() => {
      expect(subscriber.messages).toContainEqual({ type: 'board:updated', board: olderClockEdit });
    }, 3000);
  });

  it('survives rapid beacon socket resets, half-open clients on close, and SIGSTOP/SIGCONT (Ctrl-Z / fg) without lock theft or crash', async () => {
    const dataDir = await makeTempDir();
    const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
    const cliEntry = path.join(packageRoot, 'src/cli/index.ts');

    const child = spawn(
      process.execPath,
      ['--import', 'tsx', cliEntry, 'serve', '--port', '0', '--data-dir', dataDir],
      { cwd: packageRoot, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let childAlive = true;
    onTestFinished(() => {
      if (childAlive) {
        try {
          child.kill('SIGCONT');
          child.kill('SIGKILL');
        } catch {
          // exited
        }
      }
    });

    const [line] = (await new Promise<Buffer>((resolve) => child.stdout.once('data', resolve)))
      .toString()
      .split('\n');
    const started = JSON.parse(line ?? '') as { url: string; pid: number };
    const lockInfo = JSON.parse(await readFile(path.join(dataDir, 'boards.lock'), 'utf8')) as {
      lockPort: number;
    };

    // 1. Rapid abrupt connects/destroys (nc -z style) against beacon port must never crash the server
    await Promise.all(
      Array.from(
        { length: 120 },
        () =>
          new Promise<void>((resolve) => {
            const sock = createConnection({ host: '127.0.0.1', port: lockInfo.lockPort }, () => {
              sock.resetAndDestroy();
              resolve();
            });
            sock.on('error', () => resolve());
          }),
      ),
    );
    expect((await call(started.url, 'GET', '/api/health')).status).toBe(200);

    // 2. SIGSTOP (Ctrl-Z) must NOT allow a second starter to steal the lock, and SIGCONT (fg) must not crash
    process.kill(started.pid, 'SIGSTOP');
    await sleep(50);
    await expect(acquireDataDirLock(dataDir)).rejects.toThrow(/already locked by running server/);
    process.kill(started.pid, 'SIGCONT');
    await sleep(50);
    expect((await call(started.url, 'GET', '/api/health')).status).toBe(200);

    // 3. Clean shutdown while a half-open probe client connects
    const halfOpen = createConnection({ host: '127.0.0.1', port: lockInfo.lockPort });
    halfOpen.on('error', () => undefined);
    onTestFinished(() => {
      halfOpen.destroy();
    });
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    childAlive = false;
  });

  it(
    'guarantees single ownership across leftover evict directories and concurrent shutdown handoffs',
    { timeout: 30_000 },
    async () => {
      const dataDir = await makeTempDir();
      const evictDir = path.join(dataDir, 'boards.lock.evict');
      const pastTime = new Date(Date.now() - 20_000);
      for (let round = 0; round < 10; round++) {
        await mkdir(evictDir, { recursive: true });
        const oldMarker = path.join(evictDir, 'crashed.owner');
        // Alternate between fresh dead-PID markers (exercising immediate dead-PID eviction)
        // and aged markers (exercising mtime-based stale eviction).
        await writeFile(oldMarker, round % 2 === 0 ? '999999999' : '1');
        if (round % 2 === 1) {
          await utimes(oldMarker, pastTime, pastTime);
          await utimes(evictDir, pastTime, pastTime);
        }
        await writeFile(
          path.join(dataDir, 'boards.lock'),
          JSON.stringify({ pid: 999_999_999, token: `dead_${round}`, lockPort: 1, acquiredAt: 1 }),
        );

        const results = await Promise.allSettled(
          Array.from({ length: 12 }, () => acquireDataDirLock(dataDir)),
        );
        const winners = results.filter(
          (r): r is PromiseFulfilledResult<() => Promise<void>> => r.status === 'fulfilled',
        );
        const losers = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(11);
        for (const loser of losers) {
          expect(String(loser.reason)).toMatch(/already locked by running server/);
        }

        const handoff = await Promise.allSettled([
          winners[0]!.value(),
          acquireDataDirLock(dataDir),
          acquireDataDirLock(dataDir),
          acquireDataDirLock(dataDir),
          acquireDataDirLock(dataDir),
        ]);
        const nextWinners = handoff
          .slice(1)
          .filter(
            (r): r is PromiseFulfilledResult<() => Promise<void>> => r.status === 'fulfilled',
          );
        expect(nextWinners.length).toBeLessThanOrEqual(1);
        for (const w of nextWinners) await w.value();
      }
    },
  );

  it(
    'prevents double ownership even when a contender holding boards.lock.evict is SIGSTOPped for > 5s mid-eviction',
    { timeout: 30_000 },
    async () => {
      const dataDir = await makeTempDir();
      await writeFile(
        path.join(dataDir, 'boards.lock'),
        JSON.stringify({ pid: 999_999_999, token: 'crashed_before', lockPort: 1, acquiredAt: 1 }),
      );

      // Spawn a child contender that starts its worker beacon, claims boards.lock.evict,
      // announces readiness right before evicting stale boards.lock, and waits to be SIGSTOPped.
      const childScript = `
        import { mkdir, open, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
        import { createServer } from 'node:net';
        import path from 'node:path';
        import { setTimeout as sleep } from 'node:timers/promises';

        const dataDir = process.argv[1];
        const token = 'paused_contender';
        const beacon = createServer((sock) => {
          sock.on('error', () => sock.destroy());
          sock.end('wb-lock:' + token + '\\n');
        });
        await new Promise((resolve) => beacon.listen(0, '127.0.0.1', resolve));
        const addr = beacon.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const payload = { pid: process.pid, token, lockPort: port, acquiredAt: Date.now() };
        const staging = path.join(dataDir, '.boards.lock.evict.' + token + '.stg');
        const evictDir = path.join(dataDir, 'boards.lock.evict');
        await mkdir(staging, { recursive: true });
        await writeFile(path.join(staging, token + '.owner'), JSON.stringify(payload));
        await rename(staging, evictDir);

        process.stdout.write('IN_EVICT\\n');
        // Wait until parent SIGSTOPs and then SIGCONTs us (> 5.1s later)
        await sleep(300);

        await unlink(path.join(dataDir, 'boards.lock')).catch(() => undefined);
        const h = await open(path.join(dataDir, 'boards.lock'), 'wx');
        await h.writeFile(JSON.stringify(payload));
        await h.close();
        await unlink(path.join(evictDir, token + '.owner')).catch(() => undefined);
        await rmdir(evictDir).catch(() => undefined);
        process.stdout.write('CLAIMED\\n');
        await sleep(30_000);
      `;

      const child = spawn(process.execPath, ['--input-type=module', '-e', childScript, dataDir], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let childAlive = true;
      onTestFinished(() => {
        if (childAlive) {
          try {
            child.kill('SIGCONT');
            child.kill('SIGKILL');
          } catch {
            // exited
          }
        }
      });

      await new Promise<void>((resolve, reject) => {
        child.once('exit', (code) => reject(new Error(`child exited prematurely (${code})`)));
        child.stdout.on('data', (chunk: Buffer) => {
          if (chunk.toString().includes('IN_EVICT')) resolve();
        });
      });

      // Suspend child mid-eviction for 5.2s (> EVICT_DIR_STALE_MS = 5_000ms)
      process.kill(child.pid!, 'SIGSTOP');

      const secondContender = acquireDataDirLock(dataDir);
      await sleep(5_200);

      // Resume first contender; it must remain sole owner while secondContender rejects
      process.kill(child.pid!, 'SIGCONT');

      await expect(secondContender).rejects.toThrow(/already locked by running server/);
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('exit', resolve));
      childAlive = false;
    },
  );

  it('reports appliedMutation on GET /api/boards/:id only when X-WB-Pending-Mutation-Id matches an applied write', async () => {
    const server = await startTestServer();
    const created = await fetch(`${server.url}/api/boards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Mutation Check', project: 'a' }),
    });
    const { board: initial } = (await created.json()) as { board: BoardDocument };

    // Plain GET (used by `wb get`) never includes appliedMutation
    const plainRes = await fetch(`${server.url}/api/boards/${initial.id}`);
    const plainJson = (await plainRes.json()) as Record<string, unknown>;
    expect(Object.keys(plainJson).sort()).toEqual(['board', 'selectedIds']);

    // Unknown pending mutation ID omits appliedMutation
    const unappliedRes = await fetch(`${server.url}/api/boards/${initial.id}`, {
      headers: { 'X-WB-Pending-Mutation-Id': 'mut_not_applied' },
    });
    const unappliedJson = (await unappliedRes.json()) as Record<string, unknown>;
    expect(unappliedJson.appliedMutation).toBeUndefined();

    // Apply PATCH with X-WB-Mutation-Id and verify tagged WS broadcast includes previousBoard while untagged omits it
    const wsUrl = server.url.replace(/^http/, 'ws') + '/ws';
    const ws = new WebSocket(wsUrl, { headers: { origin: server.url } });
    onTestFinished(() => ws.close());
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'subscribe', boardId: initial.id } satisfies WsClientMessage));
    await sleep(15);
    const wsMessages: WsServerMessage[] = [];
    ws.on('message', (raw) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8');
      wsMessages.push(WsServerMessageSchema.parse(JSON.parse(text)));
    });

    const patchRes = await fetch(`${server.url}/api/boards/${initial.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'X-WB-Mutation-Id': 'mut_c_123',
      },
      body: JSON.stringify({ project: 'c' }),
    });
    const patched = (await patchRes.json()) as {
      board: BoardDocument;
      previousBoard: BoardDocument;
    };
    expect(patched.previousBoard.project).toBe('a');
    expect(patched.board.project).toBe('c');

    for (let i = 0; i < 50 && wsMessages.length < 1; i++) await sleep(10);
    expect(wsMessages[0]).toEqual({
      type: 'board:updated',
      board: patched.board,
      mutationId: 'mut_c_123',
      previousBoard: patched.previousBoard,
    });

    // Untagged PATCH (e.g. CLI) omits both mutationId and previousBoard on WS
    await fetch(`${server.url}/api/boards/${initial.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Untagged CLI Update' }),
    });
    for (let i = 0; i < 50 && wsMessages.length < 2; i++) await sleep(10);
    const untaggedMsg = wsMessages[1];
    expect(untaggedMsg?.type).toBe('board:updated');
    expect(untaggedMsg).not.toHaveProperty('mutationId');
    expect(untaggedMsg).not.toHaveProperty('previousBoard');

    // Perform 16 additional browser mutations from another editor; mut_c_123 must STILL be returned
    // immediately on a reconnecting WS subscribe with pendingMutationId: 'mut_c_123' AND on HTTP GET!
    for (let idx = 0; idx < 16; idx++) {
      await fetch(`${server.url}/api/boards/${initial.id}/operations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-WB-Mutation-Id': `other_browser_mut_${idx}`,
        },
        body: JSON.stringify({
          operations: [
            { op: 'defineLabel', label: { id: `lbl_${idx}`, name: `L${idx}`, color: 'green' } },
          ],
        }),
      });
    }

    const reconnWs = new WebSocket(wsUrl, { headers: { origin: server.url } });
    onTestFinished(() => reconnWs.close());
    await new Promise<void>((resolve, reject) => {
      reconnWs.once('open', () => resolve());
      reconnWs.once('error', reject);
    });
    const reconnMessages: WsServerMessage[] = [];
    reconnWs.on('message', (raw) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8');
      reconnMessages.push(WsServerMessageSchema.parse(JSON.parse(text)));
    });
    reconnWs.send(
      JSON.stringify({
        type: 'subscribe',
        boardId: initial.id,
        pendingMutationId: 'mut_c_123',
      } satisfies WsClientMessage),
    );
    for (let i = 0; i < 50 && reconnMessages.length < 1; i++) await sleep(10);
    expect(reconnMessages[0]).toEqual({
      type: 'mutation:applied',
      boardId: initial.id,
      appliedMutation: {
        mutationId: 'mut_c_123',
        previousBoard: patched.previousBoard,
        board: patched.board,
      },
    });

    const boardFile = path.join(server.dataDir, 'boards', `${initial.id}.json`);
    const resetDoc: BoardDocument = {
      ...initial,
      title: 'External Lower Rev',
      project: 'b',
      revision: 1,
    };
    await writeFile(boardFile, JSON.stringify(resetDoc, null, 2));

    const checkRes = await fetch(`${server.url}/api/boards/${initial.id}`, {
      headers: { 'X-WB-Pending-Mutation-Id': 'mut_c_123' },
    });
    const checkState = BoardStateResponseSchema.parse(await checkRes.json());
    expect(checkState.board).toMatchObject({
      title: 'External Lower Rev',
      project: 'b',
      revision: 1,
    });
    expect(checkState.appliedMutation).toEqual({
      mutationId: 'mut_c_123',
      previousBoard: patched.previousBoard,
      board: patched.board,
    });
  });
});
