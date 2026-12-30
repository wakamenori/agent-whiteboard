import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEFAULT_PORT } from '../../src/server/app';
import { readServerInfo, writeServerInfo } from '../../src/server/runtime';
import type { BoardDocument, BoardSummary, TextOverflowWarning } from '../../src/shared';
import { boxes, connector, section, sticky } from '../shared/helpers';
import { makeTempDir, startTestServer } from './helpers';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'src/cli/index.ts');
const flow = [
  sticky('a'),
  sticky('b'),
  {
    op: 'upsert',
    element: {
      type: 'connector',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'b' },
    },
  },
];

vi.setConfig({ testTimeout: 30_000 });

interface CliOptions {
  env: Record<string, string>;
  stdin?: string;
  cwd?: string;
}

async function runCli(args: string[], { env, stdin = '', cwd = PACKAGE_ROOT }: CliOptions) {
  const { WB_SERVER_URL: _url, WB_PORT: _port, WB_DATA_DIR: _dir, ...inherited } = process.env;
  const child = spawn(process.execPath, ['--import', TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    env: { ...inherited, ...env },
  });
  child.stdin.on('error', () => undefined).end(stdin);
  const [stdout, stderr, code] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    ),
  ]);
  return { stdout, stderr, code };
}

interface CliOutput {
  board: BoardDocument;
  boards: BoardSummary[];
  selectedIds: string[];
  createdIds: string[];
  deletedIds: string[];
  warnings?: TextOverflowWarning[];
  deleted: boolean;
  url: string;
  opened: boolean;
  unassignedCount: number;
  projects: Array<{ project: string; boardCount: number; updatedAt: string }>;
}

interface CliErrorOutput {
  exitCode: number | null;
  error: string;
  code?: string;
  operationIndex?: number;
}

/** Runs a command that must succeed and returns the JSON it prints. */
async function wb<T = CliOutput>(args: string[], options: CliOptions): Promise<T> {
  const { stdout, stderr, code } = await runCli(args, options);
  expect({ args, code, stderr }).toEqual({ args, code: 0, stderr: '' });
  return JSON.parse(stdout) as T;
}

/** Runs a command that must fail and returns the JSON error it prints. */
async function wbError(args: string[], options: CliOptions): Promise<CliErrorOutput> {
  const { stdout, stderr, code } = await runCli(args, options);
  expect({ args, stdout }).toEqual({ args, stdout: '' });
  return { exitCode: code, ...(JSON.parse(stderr) as Omit<CliErrorOutput, 'exitCode'>) };
}

async function getFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('wb', () => {
  it('drives a board from creation to deletion', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: `${url}/` };

    const created = await wb(['create', '--title', 'Flow', '--project', 'alpha'], { env });
    const id: string = created.board.id;
    expect(created.url).toBe(`${url}/b/${id}`);
    expect((await wb(['list', '--project', 'alpha'], { env })).boards).toMatchObject([
      { id, title: 'Flow' },
    ]);
    expect((await wb(['list', '--project', 'beta'], { env })).boards).toEqual([]);

    const fromArray = await wb(['apply', id], { env, stdin: JSON.stringify(flow) });
    expect(fromArray.board.id).toBe(id);
    expect(fromArray.createdIds).toHaveLength(3);
    const fromObject = await wb(['apply', id], {
      env,
      stdin: JSON.stringify({ operations: [sticky('c')] }),
    });
    expect(fromObject.createdIds).toEqual(['c']);
    expect(
      (await wb(['apply', id, '--ops', JSON.stringify([sticky('d')])], { env })).createdIds,
    ).toEqual(['d']);
    const file = path.join(await makeTempDir(), 'ops.json');
    await writeFile(file, JSON.stringify([{ op: 'delete', id: 'd' }]));
    expect((await wb(['apply', id, '--file', file], { env })).deletedIds).toEqual(['d']);

    const laidOutBoard = (
      await wb(['layout', id, '--mode', 'flow', '--direction', 'TB', '--gap', '60'], { env })
    ).board;
    const { elements } = laidOutBoard;
    const [a, b] = boxes(laidOutBoard, ['a', 'b']);
    expect(b!.y).toBeGreaterThanOrEqual(a!.y + a!.height + 60);

    expect(await wb(['get', id], { env })).toMatchObject({
      board: { id, elements },
      selectedIds: [],
    });
    expect(await wb(['delete', id], { env })).toEqual({ deleted: true, id });
    expect(await wbError(['get', id], { env })).toMatchObject({ exitCode: 1, status: 404 });
  });

  it('summarizes committed changes without printing the board or hiding errors', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const { board } = await wb(['create', '--title', 'Summary'], { env });
    const args = ['apply', board.id, '--summary'];
    const added = await wb(args, { env, stdin: JSON.stringify([sticky('a')]) });
    expect(added).toEqual({ createdIds: ['a'], deletedIds: [], warnings: [] });

    const operations = [{ op: 'delete', id: 'a' }, sticky('b')];
    const replaced = await wb([...args, '--ops', JSON.stringify({ operations })], { env });
    expect(replaced).toEqual({ createdIds: ['b'], deletedIds: ['a'], warnings: [] });
    expect(await wbError(args, { env, stdin: JSON.stringify(operations) })).toMatchObject({
      exitCode: 1,
      code: 'NOT_FOUND',
      operationIndex: 0,
    });
    expect(Object.keys((await wb(['get', board.id], { env })).board.elements)).toEqual(['b']);
  });

  it('reports TEXT_OVERFLOW warnings on wb apply only for undersized touched elements', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const { board } = await wb(['create', '--title', 'Overflow'], { env });

    const undersized = await wb(['apply', board.id], {
      env,
      stdin: JSON.stringify([
        {
          op: 'upsert',
          element: {
            id: 'axis',
            type: 'text',
            text: '▲ 不確実性 U：高（不確実）',
            fontSize: 'sm',
            width: 220,
            height: 24,
          },
        },
      ]),
    });
    expect(undersized.warnings).toEqual([
      {
        id: 'axis',
        code: 'TEXT_OVERFLOW',
        currentHeight: 24,
        suggestedHeight: expect.any(Number),
      },
    ]);
    const suggestedHeight = undersized.warnings![0]!.suggestedHeight;
    expect(suggestedHeight).toBeGreaterThan(24);
    const summary = await wb(['apply', board.id, '--summary'], {
      env,
      stdin: JSON.stringify([{ op: 'update', id: 'axis', patch: { height: 24 } }]),
    });
    expect(summary).toEqual({ createdIds: [], deletedIds: [], warnings: undersized.warnings });

    // An unrelated well-sized batch omits warnings even while `axis` remains undersized.
    const clean = await wb(['apply', board.id], {
      env,
      stdin: JSON.stringify([sticky('ok', { text: 'fits cleanly' })]),
    });
    expect(clean).not.toHaveProperty('warnings');

    // A batch that fixes an earlier undersized op in a later op omits warnings.
    const fixedInBatch = await wb(['apply', board.id], {
      env,
      stdin: JSON.stringify([
        {
          op: 'upsert',
          element: {
            id: 'fixed',
            type: 'text',
            text: '▲ 不確実性 U：高（不確実）',
            fontSize: 'sm',
            width: 220,
            height: 24,
          },
        },
        { op: 'update', id: 'fixed', patch: { height: suggestedHeight } },
      ]),
    });
    expect(fixedInBatch).not.toHaveProperty('warnings');
  });

  it('reads a compact overview or just the requested elements without changing the board', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const {
      board: { id },
    } = await wb(['create', '--title', 'Overview'], { env });
    const { board } = await wb(['apply', id], {
      env,
      stdin: JSON.stringify([
        section('group', { title: 'Plan' }),
        sticky('a', { sectionId: 'group', text: [{ runs: [{ text: 'Design', bold: true }] }] }),
        sticky('b'),
        connector('edge', 'a', 'b', { label: 'next' }),
      ]),
    });
    const overview = await wb(['get', id, '--summary'], { env });
    expect(overview).toMatchObject({
      board: {
        id,
        title: 'Overview',
        elements: {
          group: { type: 'section', title: 'Plan' },
          a: {
            type: 'sticky',
            text: 'Design',
            sectionId: 'group',
            x: expect.any(Number),
            y: expect.any(Number),
            width: expect.any(Number),
            height: expect.any(Number),
          },
          b: { text: 'b' },
          edge: {
            type: 'connector',
            label: 'next',
            start: { kind: 'box', id: 'a' },
            end: { kind: 'box', id: 'b' },
          },
        },
      },
      selectedIds: [],
    });
    expect(overview.board.elements.a).not.toHaveProperty('color');
    const part = await wb(['get', id, '--ids', ' a,edge,a '], { env });
    expect(part.board.elements).toEqual({ a: board.elements.a, edge: board.elements.edge });
    const one = await wb(['get', id, '--ids', 'edge', '--summary'], { env });
    expect(one.board.elements).toEqual({ edge: overview.board.elements.edge });
    expect(await wbError(['get', id, '--ids', 'a,missing,constructor'], { env })).toMatchObject({
      exitCode: 1,
      missingIds: ['missing', 'constructor'],
    });
    expect(await wbError(['get', id, '--selected'], { env })).toMatchObject({
      exitCode: 1,
      error: expect.stringContaining('no elements are currently selected'),
    });
    expect(await wb(['get', id], { env })).toEqual({ board, selectedIds: [] });
  });

  it('explores nested sections, searches normalized text and preserves explicit scope', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const {
      board: { id },
    } = await wb(['create', '--title', 'Nested'], { env });
    const { board } = await wb(['apply', id], {
      env,
      stdin: JSON.stringify([
        section('outer'),
        section('inner', { title: 'API', sectionId: 'outer' }),
        sticky('a', {
          sectionId: 'inner',
          text: [{ runs: [{ text: 'ＡＰＩ', bold: true }, { text: ' v2' }] }],
        }),
        sticky('b'),
        connector('c', 'a', 'b', { label: 'api next' }),
      ]),
    });
    expect(await wb(['get', id, '--outline'], { env })).toEqual({
      id,
      title: 'Nested',
      revision: board.revision,
      count: 5,
      outside: 2,
      sections: {
        outer: { title: 'outer', count: 2 },
        inner: { title: 'API', sectionId: 'outer', count: 1 },
      },
    });
    const scope = ['--section', 'outer'];
    const subset = await wb(['get', id, ...scope], { env });
    expect(subset.board.elements).toEqual({
      outer: board.elements.outer,
      inner: board.elements.inner,
      a: board.elements.a,
    });
    const texts = await wb(['get', id, ...scope, '--text-only'], { env });
    expect(texts.board.elements).toEqual({ outer: 'outer', inner: 'API', a: 'ＡＰＩ v2' });
    const search = ['search', 'aPi', '--board', id];
    const matches = {
      inner: { type: 'section', sectionId: 'outer', text: 'API' },
      a: { type: 'sticky', sectionId: 'inner', text: 'ＡＰＩ v2' },
    };
    expect((await wb([...search, ...scope], { env })).board.elements).toEqual(matches);
    expect((await wb(search, { env })).board.elements).toEqual({
      ...matches,
      c: { type: 'connector', text: 'api next' },
    });
    expect((await wb(['search', '.*', '--board', id], { env })).board.elements).toEqual({});
    for (const key of ['a', 'missing']) {
      expect(await wbError(['get', id, '--section', key], { env })).toMatchObject({ exitCode: 1 });
    }
  });

  it('compares complete snapshots by content, including changes at equal revisions', async () => {
    const { url, dataDir } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const {
      board: { id },
    } = await wb(['create', '--title', 'Snapshot'], { env });
    await wb(['apply', id], { env, stdin: JSON.stringify([sticky('a'), sticky('b')]) });
    const state = await wb(['get', id], { env });
    const file = path.join(dataDir, 'baseline.json');
    const compare = ['get', id, '--diff', file];
    const save = async (input: unknown) => writeFile(file, JSON.stringify(input));
    await save(state);
    const unchanged = {
      boardId: id,
      revision: state.board.revision,
      selectedIds: [],
      added: {},
      updated: {},
      deletedIds: [],
    };
    expect(await wb(compare, { env })).toEqual(unchanged);
    const { board } = await wb(['apply', id, '--compact'], {
      env,
      stdin: JSON.stringify([
        ['update', 'a', { text: 'edited' }],
        ['delete', 'b'],
        ['text', 'c', 'new'],
        { op: 'defineLabel', label: { id: 'bug', name: 'Bug', color: 'pink' } },
      ]),
    });
    const baseline = { ...state, board: { ...state.board, revision: board.revision } };
    await save(baseline);
    expect(await wb(compare, { env })).toEqual({
      ...unchanged,
      revision: board.revision,
      added: { c: board.elements.c },
      updated: { a: board.elements.a },
      deletedIds: ['b'],
      metadata: {
        createdAt: board.createdAt,
        title: board.title,
        project: board.project,
        labels: board.labels,
        properties: board.properties,
      },
    });
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(baseline));
    await save({ ...state, board: { ...state.board, id: 'board_other' } });
    expect(await wbError(compare, { env })).toMatchObject({
      exitCode: 1,
      error: expect.stringContaining('different board'),
    });
    await save(await wb(['get', id, '--ids', 'a'], { env }));
    expect(await wbError(compare, { env })).toMatchObject({ exitCode: 2 });
  });

  it('expands mixed compact batches atomically and keeps list and layout summaries small', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const {
      board: { id },
    } = await wb(['create', '--title', 'Batch', '--project', 'demo'], { env });
    const args = ['apply', id, '--compact', '--summary'];
    const operations = [
      ['section', 's', 'Plan'],
      ['shape', 'a', 'A', { sectionId: 's' }],
      sticky('b'),
      ['connector', 'edge', 'a', 'b', { label: 'next' }],
    ];
    expect(await wb(args, { env, stdin: JSON.stringify({ operations }) })).toEqual({
      createdIds: ['s', 'a', 'b', 'edge'],
      deletedIds: [],
      warnings: [],
    });
    expect(await wb(['list', '--summary', '--project', 'demo'], { env })).toEqual({
      boards: [{ id, title: 'Batch', project: 'demo', elementCount: 4 }],
      focusedBoardId: null,
    });
    const arranged = await wb(['layout', id, '--mode', 'grid', '--summary'], { env });
    const state = await wb(['get', id], { env });
    expect(arranged).toEqual({ boardId: id, revision: state.board.revision, elementCount: 4 });
    expect(state.board.elements.edge).toMatchObject({
      label: 'next',
      start: { id: 'a' },
      end: { id: 'b' },
    });
    for (const bad of [
      ['delete', 'a', 'extra'],
      ['sticky', 'x', 'x', { id: 'b' }],
      ['unknown', 'a'],
    ]) {
      expect(
        await wbError(args, { env, stdin: JSON.stringify([['delete', 'b'], bad]) }),
      ).toMatchObject({ exitCode: 2 });
    }
    const invalid = JSON.stringify([
      ['delete', 'b'],
      ['update', 'missing', { text: 'bad' }],
    ]);
    expect(await wbError(args, { env, stdin: invalid })).toMatchObject({
      exitCode: 1,
      operationIndex: 1,
    });
    expect(await wbError(['apply', id], { env, stdin: '[["delete","a"]]' })).toMatchObject({
      exitCode: 1,
    });
    expect(await wb(['get', id], { env })).toEqual(state);
  });

  it('reads the focused board and its live selection', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    expect(await wbError(['get', '--focused'], { env })).toMatchObject({
      exitCode: 1,
      status: 404,
    });

    const { board } = await wb(['create', '--title', 'Focused'], { env });
    const applied = await wb(['apply', board.id], { env, stdin: JSON.stringify(flow) });
    const socket = new WebSocket(`${url.replace('http', 'ws')}/ws`);
    onTestFinished(() => socket.close());
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    socket.send(JSON.stringify({ type: 'selection', boardId: board.id, selectedIds: ['b'] }));
    socket.send(JSON.stringify({ type: 'focus', boardId: board.id }));
    await vi.waitFor(async () => {
      const health = (await (await fetch(`${url}/api/health`)).json()) as {
        focusedBoardId: string | null;
      };
      expect(health.focusedBoardId).toBe(board.id);
    });
    expect((await wb(['get', '--focused'], { env })).board.id).toBe(board.id);
    const hits = await wb(['search', 'b'], { env });
    expect(hits.selectedIds).toEqual(['b']);
    expect(hits.board.elements).toEqual({ b: { type: 'sticky', text: 'b' } });
    const selected = await wb(['get', '--focused', '--selected'], { env });
    expect(selected.selectedIds).toEqual(['b']);
    expect(selected.board.elements).toEqual({ b: applied.board.elements.b });
    const compact = await wb(['get', board.id, '--selected', '--summary'], { env });
    expect(Object.keys(compact.board.elements)).toEqual(['b']);
    expect(compact.board.elements.b).not.toHaveProperty('color');
    const other = await wb(['get', '--focused', '--ids', 'a'], { env });
    expect(other.selectedIds).toEqual([]);
    expect(other.board.elements).toEqual({ a: applied.board.elements.a });
  });

  it('opens boards in the browser', async () => {
    const { url } = await startTestServer();
    const binDir = await makeTempDir();
    const openedFile = path.join(binDir, 'opened');
    for (const name of ['open', 'xdg-open']) {
      await writeFile(path.join(binDir, name), `#!/bin/sh\necho "$1" >> "${openedFile}"\n`);
      await chmod(path.join(binDir, name), 0o755);
    }
    const env = { WB_SERVER_URL: url, PATH: `${binDir}${path.delimiter}${process.env.PATH}` };

    const { board } = await wb(['create', '--title', 'Open me', '--open'], { env });
    const boardUrl = `${url}/b/${board.id}`;
    await vi.waitFor(
      async () => expect(await readFile(openedFile, 'utf8')).toBe(`${boardUrl}\n`),
      5000,
    );
    expect(await wb(['open', board.id], { env })).toEqual({ url: boardUrl });
    await vi.waitFor(
      async () => expect(await readFile(openedFile, 'utf8')).toBe(`${boardUrl}\n`.repeat(2)),
      5000,
    );
    expect(await wbError(['open', 'board_missing'], { env })).toMatchObject({ status: 404 });
  });

  it('passes on why the server rejected a batch', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const { board } = await wb(['create', '--title', 'Errors'], { env });

    expect(
      await wbError(['apply', board.id], { env, stdin: '[{"op":"delete","id":"zzz"}]' }),
    ).toMatchObject({
      exitCode: 1,
      status: 404,
      code: 'NOT_FOUND',
      operationIndex: 0,
    });
    expect(await wbError(['apply', board.id], { env, stdin: '[{"op":"nope"}]' })).toMatchObject({
      status: 400,
    });
    expect(await wbError(['layout', board.id, '--mode', 'spiral'], { env })).toMatchObject({
      status: 400,
    });
    expect((await wbError(['apply', board.id], { env, stdin: 'oops' })).error).toContain(
      'not valid JSON',
    );
  });

  it('exits with 2 for wrong usage, without needing a server', async () => {
    const env = { WB_SERVER_URL: 'http://127.0.0.1:1' };
    const wrong = [
      ['nope'],
      ['create'],
      ['get'],
      ['get', 'x', '--focused'],
      ['get', 'x', '--ids', ' , '],
      ['get', '--focused', '--selected', '--ids', 'a'],
      ['get', 'x', '--summary', '--text-only'],
      ['get', 'x', '--outline', '--ids', 'a'],
      ['get', 'x', '--diff', 'file', '--section', 'a'],
      ['get', 'x', '--section', 's', '--selected'],
      ['search'],
      ['search', ' '],
      ['search', 'a', 'b'],
      ['search', 'a', '--board', ''],
      ['delete', 'x', 'y'],
      ['list', '--unknown'],
      ['list', '--project', 'a', '--here'],
      ['create', '--title', 'x', '--project', 'a', '--no-project'],
      ['apply', 'x', '--ops', '[]', '--file', 'y'],
      ['layout', 'x'],
      ['layout', 'x', '--mode', 'grid', '--gap', 'wide'],
      ['serve', '5000'],
    ];
    const results = await Promise.all(wrong.map((args) => wbError(args, { env })));
    expect(results.map(({ exitCode }) => exitCode)).toEqual(wrong.map(() => 2));
  });

  it('auto-tags current project, filters with --here, and summarizes projects', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const projectDir = path.join(await makeTempDir(), 'sample-repo');
    await mkdir(projectDir);
    execFileSync('git', ['init', '-q'], { cwd: projectDir });

    const auto = await wb(['create', '--title', 'Current Repo'], { env, cwd: projectDir });
    expect(auto.board.project).toBe('sample-repo');

    const other = await wb(['create', '--title', 'Other Repo', '--project', 'other-app'], {
      env,
      cwd: projectDir,
    });
    const bare = await wb(['create', '--title', 'Unassigned', '--no-project'], {
      env,
      cwd: projectDir,
    });
    expect(bare.board.project).toBeUndefined();

    const hereList = await wb(['list', '--here'], { env, cwd: projectDir });
    expect(hereList.boards).toMatchObject([{ id: auto.board.id, project: 'sample-repo' }]);

    const summary = await wb(['projects'], { env, cwd: projectDir });
    expect(summary.unassignedCount).toBe(1);
    expect(summary.projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ project: 'sample-repo', boardCount: 1 }),
        expect.objectContaining({ project: 'other-app', boardCount: 1 }),
      ]),
    );
    expect(other.board.project).toBe('other-app');
  });

  it('documents every command', async () => {
    const help = await runCli(['--help'], { env: {} });
    expect(help.code).toBe(0);
    for (const command of [
      'serve',
      'list',
      'projects',
      'create',
      'get',
      'search',
      'apply',
      'layout',
      'delete',
      'open',
    ]) {
      expect(help.stdout).toContain(`wb ${command}`);
    }
    const getHelp = await runCli(['get', '--help'], { env: {} });
    for (const flag of [
      '--focused',
      '--summary',
      '--ids',
      '--selected',
      '--outline',
      '--section',
      '--text-only',
      '--diff',
    ]) {
      expect(getHelp.stdout).toContain(flag);
    }
    expect((await runCli(['apply', '--help'], { env: {} })).stdout).toContain('"op":"upsert"');
  });
});

async function readServerPids(dataDir: string): Promise<number[]> {
  return (await readFile(path.join(dataDir, 'server.log'), 'utf8'))
    .split('\n')
    .filter((line) => line.startsWith('{"url"'))
    .map((line) => (JSON.parse(line) as { pid: number }).pid);
}

function stopSpawnedServers(dataDir: string): void {
  onTestFinished(async () => {
    for (const pid of await readServerPids(dataDir).catch(() => [])) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already exited
      }
    }
  });
}

describe('server start', () => {
  it('starts a background server once and reuses it', async () => {
    const dataDir = await makeTempDir();
    const env = { WB_PORT: String(await getFreePort()), WB_DATA_DIR: dataDir };
    expect((await wbError(['list', '--no-autostart'], { env })).error).toContain('wb serve');
    stopSpawnedServers(dataDir);

    const { board } = await wb(['create', '--title', 'Auto'], { env });
    expect((await wb(['list'], { env })).boards).toMatchObject([{ id: board.id }]);
    expect(await readServerPids(dataDir)).toHaveLength(1);
  });

  it('reports a port that something else is using', async () => {
    const other = createServer((_req, res) => res.end('hello'));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void other.close());
    const env = {
      WB_PORT: String((other.address() as AddressInfo).port),
      WB_DATA_DIR: await makeTempDir(),
    };
    expect((await wbError(['list'], { env })).error).toContain('in use by something else');
  });

  it('serves until SIGTERM and then exits cleanly, even with an open WebSocket', async () => {
    const dataDir = await makeTempDir();
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', CLI_ENTRY, 'serve', '--port', '0', '--data-dir', dataDir],
      { cwd: PACKAGE_ROOT, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    onTestFinished(() => void child.kill('SIGKILL'));
    const exited = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    const [line] = (await new Promise<Buffer>((resolve) => child.stdout.once('data', resolve)))
      .toString()
      .split('\n');
    const started = JSON.parse(line ?? '') as { url: string; dataDir: string };
    expect(started.dataDir).toBe(dataDir);

    const socket = new WebSocket(`${started.url.replace('http', 'ws')}/ws`);
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    child.kill('SIGTERM');
    expect(await Promise.race([exited, sleep(5000, 'still running')])).toEqual({
      code: 0,
      signal: null,
    });
    expect(await readServerInfo(dataDir)).toBeNull();
  });

  it('falls back when the default port is busy and starts only one server under concurrent CLI calls', async () => {
    const blocker = createServer((_req, res) => res.end('occupied'));
    const blockedByTest = await new Promise<boolean>((resolve) => {
      blocker.once('error', () => resolve(false));
      blocker.listen(DEFAULT_PORT, '127.0.0.1', () => resolve(true));
    });
    if (blockedByTest) onTestFinished(() => void blocker.close());

    const dataDir = await makeTempDir();
    const env = { WB_DATA_DIR: dataDir };
    stopSpawnedServers(dataDir);

    const [first, second] = await Promise.all([
      wb(['create', '--title', 'First'], { env }),
      wb(['create', '--title', 'Second'], { env }),
    ]);
    const info = await readServerInfo(dataDir);
    expect(info).not.toBeNull();
    expect(info!.port).not.toBe(DEFAULT_PORT);
    expect(first.url).toBe(`${info!.url}/b/${first.board.id}`);
    expect(second.url).toBe(`${info!.url}/b/${second.board.id}`);
    expect((await wb(['list'], { env })).boards).toHaveLength(2);
    expect(await readServerPids(dataDir)).toHaveLength(1);
  });

  it('recovers automatically when server.json points to a dead server', async () => {
    const dataDir = await makeTempDir();
    const deadPort = await getFreePort();
    await writeServerInfo(dataDir, {
      url: `http://127.0.0.1:${deadPort}`,
      port: deadPort,
      pid: 999_999,
    });

    const env = { WB_DATA_DIR: dataDir };
    stopSpawnedServers(dataDir);

    const created = await wb(['create', '--title', 'Recovered'], { env });
    const info = await readServerInfo(dataDir);
    expect(info).not.toBeNull();
    expect(info!.pid).not.toBe(999_999);
    expect(created.url).toBe(`${info!.url}/b/${created.board.id}`);
  });

  it('builds into an isolated out-dir where built cli autostarts its sibling built server and serves web assets', async () => {
    const cacheRoot = path.join(PACKAGE_ROOT, '.cache');
    await mkdir(cacheRoot, { recursive: true });
    const outDir = await mkdtemp(path.join(cacheRoot, 'test-build-'));
    onTestFinished(() => rm(outDir, { recursive: true, force: true }));

    const buildProc = spawn(
      process.execPath,
      [path.join(PACKAGE_ROOT, 'scripts/build.mjs'), '--out-dir', outDir],
      {
        cwd: PACKAGE_ROOT,
      },
    );
    const [buildStderr, buildCode] = await Promise.all([
      text(buildProc.stderr),
      new Promise<number | null>((resolve, reject) =>
        buildProc.once('close', resolve).once('error', reject),
      ),
    ]);
    expect({ buildCode, buildStderr }).toEqual({ buildCode: 0, buildStderr: '' });

    const dataDir = await makeTempDir();
    stopSpawnedServers(dataDir);
    const { WB_SERVER_URL: _url, WB_PORT: _port, WB_DATA_DIR: _dir, ...inherited } = process.env;
    const cliProc = spawn(
      process.execPath,
      [path.join(outDir, 'cli/index.js'), 'create', '--title', 'Built'],
      {
        cwd: PACKAGE_ROOT,
        env: { ...inherited, WB_DATA_DIR: dataDir },
      },
    );
    const [stdout, stderr, code] = await Promise.all([
      text(cliProc.stdout),
      text(cliProc.stderr),
      new Promise<number | null>((resolve, reject) =>
        cliProc.once('close', resolve).once('error', reject),
      ),
    ]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    const created = JSON.parse(stdout) as { board: { id: string }; url: string };

    const info = await readServerInfo(dataDir);
    expect(info).not.toBeNull();
    const htmlRes = await fetch(info!.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('<div id="root"></div>');
    const scriptMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
    const styleMatch = html.match(/href="(\/assets\/[^"]+\.css)"/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(styleMatch?.[1]).toBeTruthy();
    const [jsRes, cssRes] = await Promise.all([
      fetch(`${info!.url}${scriptMatch![1]}`),
      fetch(`${info!.url}${styleMatch![1]}`),
    ]);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('text/javascript');
    expect((await jsRes.text()).length).toBeGreaterThan(1000);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');
    expect(created.url).toBe(`${info!.url}/b/${created.board.id}`);
  });

  it('fails fast with a clear message when WB_PORT targets a different port than the running dataDir server or when an error payload is null', async () => {
    const dataDir = await makeTempDir();
    const port1 = await getFreePort();
    const port2 = await getFreePort();
    stopSpawnedServers(dataDir);

    await wb(['list'], { env: { WB_PORT: String(port1), WB_DATA_DIR: dataDir } });
    const startedAt = Date.now();
    const conflict = await wbError(['list'], {
      env: { WB_PORT: String(port2), WB_DATA_DIR: dataDir },
    });
    expect(conflict.error).toContain('already served at');
    expect(Date.now() - startedAt).toBeLessThan(3000);

    const stub = createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ ok: true, version: '0.1.0', schemaVersion: 2, focusedBoardId: null }),
        );
        return;
      }
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('null');
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void stub.close());
    const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    const nullBodyErr = await wbError(['list'], { env: { WB_SERVER_URL: stubUrl } });
    expect(nullBodyErr.error).toContain('GET /api/boards failed');

    const legacyStub = createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: '0.1.0', focusedBoardId: null }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => legacyStub.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void legacyStub.close());
    const legacyUrl = `http://127.0.0.1:${(legacyStub.address() as AddressInfo).port}`;
    const legacyErr = await wbError(['list'], { env: { WB_SERVER_URL: legacyUrl } });
    expect(legacyErr.exitCode).toBe(1);
    expect(legacyErr.error).toContain('incompatible whiteboard server');

    const staleErr = await wbError(['list'], {
      env: { WB_SERVER_URL: stubUrl, WB_BUILD_ID: 'new-build-123' },
    });
    expect(staleErr.exitCode).toBe(1);
    expect(staleErr.error).toContain('stale whiteboard server');
  });

  it('supports RichText in --compact, layout --columns, and apply --dry-run with spatial warnings', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const {
      board: { id },
    } = await wb(['create', '--title', 'Efficiency', '--project', 'demo'], { env });

    // RichText blocks pass directly through --compact shorthand.
    const richApplied = await wb(['apply', id, '--compact', '--summary'], {
      env,
      stdin: JSON.stringify([
        ['shape', 'a', [{ runs: [{ text: 'Bold', bold: true }, ' item'] }], { x: 0, y: 0 }],
        ['shape', 'b', 'Second', { x: 0, y: 0 }],
        ['shape', 'c', 'Third', { x: 0, y: 0 }],
      ]),
    });
    expect(richApplied).toMatchObject({
      createdIds: ['a', 'b', 'c'],
      deletedIds: [],
      warnings: expect.arrayContaining([expect.objectContaining({ code: 'OVERLAP' })]),
    });

    // layout --columns 1 stacks vertically and eliminates overlaps.
    await wb(['layout', id, '--mode', 'grid', '--columns', '1', '--gap', '20', '--summary'], {
      env,
    });
    const stacked = await wb(['get', id], { env });
    const a = stacked.board.elements.a;
    const b = stacked.board.elements.b;
    const c = stacked.board.elements.c;
    if (!a || !b || !c || a.type !== 'shape' || b.type !== 'shape' || c.type !== 'shape') {
      throw new Error('expected shape elements a, b, c');
    }
    expect(a.x).toBe(b.x);
    expect(b.y).toBeGreaterThan(a.y);
    expect(c.y).toBeGreaterThan(b.y);
    const revBeforeDryRun = stacked.board.revision;

    // --dry-run validates and reports diagnostics plus resolved bounds without mutating the board.
    const dryRun = await wb(['apply', id, '--dry-run', '--compact', '--summary'], {
      env,
      stdin: JSON.stringify([
        ['shape', 'd', 'Overlapping draft', { x: a.x, y: a.y, width: 240 }],
        [
          'connector',
          'ac',
          'a',
          'c',
          { start: { side: 'right', offset: 0.25 }, end: { side: 'left' } },
        ],
      ]),
    });
    expect(dryRun).toMatchObject({
      dryRun: true,
      createdIds: ['d', 'ac'],
      deletedIds: [],
      bounds: {
        d: { x: a.x, y: a.y, width: 240, height: expect.any(Number) },
      },
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'OVERLAP', ids: ['a', 'd'] }),
      ]),
    });
    const afterDryRun = await wb(['get', id], { env });
    expect(afterDryRun.board.revision).toBe(revBeforeDryRun);
    expect(afterDryRun.board.elements.d).toBeUndefined();

    // Compact connector port overrides apply cleanly and reject conflicting id/kind.
    const linked = await wb(['apply', id, '--compact'], {
      env,
      stdin: JSON.stringify([
        [
          'connector',
          'ab_port',
          'a',
          'b',
          {
            start: { side: 'right', offset: 0.25 },
            end: { side: 'left', offset: 0.75 },
            label: 'go',
          },
        ],
      ]),
    });
    expect(linked.board.elements.ab_port).toMatchObject({
      start: { kind: 'box', id: 'a', side: 'right', offset: 0.25 },
      end: { kind: 'box', id: 'b', side: 'left', offset: 0.75 },
      label: 'go',
    });
    const badConnectorOverride = await wbError(['apply', id, '--compact'], {
      env,
      stdin: JSON.stringify([['connector', 'bad', 'a', 'b', { start: { id: 'c' } }]]),
    });
    expect(badConnectorOverride.exitCode).toBe(2);

    // Helpful error on malformed compact shorthand.
    const badCompact = await wbError(['apply', id, '--compact'], {
      env,
      stdin: JSON.stringify([['sticky', 'only-two']]),
    });
    expect(badCompact.exitCode).toBe(2);
    expect(badCompact.error).toContain('expected ["sticky", id, textOrTitle, fields?]');
  });
});
