import { spawn } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  buildCaptureUrl,
  computeCaptureViewport,
  parseCaptureOptions,
  resolveCaptureRegion,
} from '../../src/cli/captureRegion';
import { applyOperations, createBoardDocument } from '../../src/shared';
import { makeTempDir, startTestServer } from './helpers';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const WS_PATH = createRequire(import.meta.url).resolve('ws');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'src/cli/index.ts');

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

vi.setConfig({ testTimeout: 30_000 });

async function runCli(args: string[], env: Record<string, string>) {
  const {
    WB_SERVER_URL: _url,
    WB_PORT: _port,
    WB_DATA_DIR: _dir,
    WB_CHROME_PATH: _chrome,
    ...inherited
  } = process.env;
  const child = spawn(process.execPath, ['--import', TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: PACKAGE_ROOT,
    env: { ...inherited, ...env },
  });
  child.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    ),
  ]);
  return { stdout, stderr, code };
}

interface FakeChromeLog {
  commands: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }>;
}

async function createFakeChrome(
  dir: string,
  options: { mode?: 'ready' | 'error' | 'nav-error' | 'transient-context' } = {},
) {
  const logFile = path.join(dir, 'cdp-log.json');
  const scriptPath = path.join(dir, 'fake-chrome.mjs');
  const mode = options.mode ?? 'ready';
  const script = `#!${process.execPath}
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { WebSocketServer } = require(${JSON.stringify(WS_PATH)});

const commands = [];
let evalCount = 0;
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
wss.on('listening', () => {
  const addr = wss.address();
  process.stderr.write(\`DevTools listening on ws://127.0.0.1:\${addr.port}/devtools/browser/fake\\n\`);
});

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    commands.push({ method: msg.method, params: msg.params ?? {}, sessionId: msg.sessionId });
    writeFileSync(${JSON.stringify(logFile)}, JSON.stringify({ commands }, null, 2));

    if (msg.method === 'Runtime.evaluate' && ${JSON.stringify(mode)} === 'transient-context' && evalCount === 0) {
      evalCount += 1;
      ws.send(JSON.stringify({ id: msg.id, error: { message: 'Execution context was destroyed.' } }));
      return;
    }

    let result = {};
    if (msg.method === 'Target.createTarget') result = { targetId: 'target-1' };
    else if (msg.method === 'Target.attachToTarget') result = { sessionId: 'session-1' };
    else if (msg.method === 'Page.navigate' && ${JSON.stringify(mode)} === 'nav-error') {
      result = { errorText: 'net::ERR_CONNECTION_REFUSED' };
    } else if (msg.method === 'Runtime.evaluate') {
      evalCount += 1;
      result = {
        result: {
          type: 'object',
          value: ${
            mode === 'error'
              ? `{ status: 'error', message: 'simulated page failure' }`
              : `{ status: 'ready' }`
          },
        },
      };
    } else if (msg.method === 'Page.captureScreenshot') {
      result = { data: ${JSON.stringify(TINY_PNG_BASE64)} };
    }
    ws.send(JSON.stringify({ id: msg.id, result }));
    if (msg.method === 'Browser.close') {
      ws.close();
      wss.close(() => process.exit(0));
    }
  });
});
`;
  await writeFile(scriptPath, script, 'utf8');
  await chmod(scriptPath, 0o755);
  return { scriptPath, logFile };
}

describe('captureRegion pure logic', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Map' }), [
    {
      op: 'upsert',
      element: {
        id: 'sec1',
        type: 'section',
        title: 'Auth',
        x: 100,
        y: 200,
        width: 400,
        height: 300,
      },
    },
    {
      op: 'upsert',
      element: {
        id: 'a',
        type: 'sticky',
        text: 'A',
        sectionId: 'sec1',
        x: 120,
        y: 260,
        width: 150,
        height: 100,
      },
    },
    {
      op: 'upsert',
      element: {
        id: 'b',
        type: 'shape',
        shape: 'rounded',
        text: 'B',
        x: 700,
        y: 260,
        width: 200,
        height: 120,
      },
    },
    {
      op: 'upsert',
      element: {
        id: 'edge1',
        type: 'connector',
        start: { kind: 'box', id: 'a' },
        end: { kind: 'box', id: 'b' },
        label: 'calls',
      },
    },
  ]);

  it('resolves whole board, section, ids, connector endpoints, selected, and explicit rect', () => {
    expect(resolveCaptureRegion(board, [], { kind: 'all' })).toEqual({
      x: 60,
      y: 160,
      width: 880,
      height: 380,
    });
    expect(resolveCaptureRegion(board, [], { kind: 'section', sectionId: 'sec1' }, 20)).toEqual({
      x: 80,
      y: 180,
      width: 440,
      height: 340,
    });
    expect(resolveCaptureRegion(board, [], { kind: 'ids', ids: ['edge1'] }, 0)).toEqual({
      x: 120,
      y: 260,
      width: 780,
      height: 120,
    });
    expect(resolveCaptureRegion(board, ['b'], { kind: 'selected' }, 10)).toEqual({
      x: 690,
      y: 250,
      width: 220,
      height: 140,
    });
    expect(
      resolveCaptureRegion(board, [], {
        kind: 'rect',
        rect: { x: 10, y: 20, width: 300, height: 200 },
      }),
    ).toEqual({ x: 10, y: 20, width: 300, height: 200 });
  });

  it('includes free-point connectors in all, ids, selected, and section capture regions', () => {
    const { board: freeBoard } = applyOperations(createBoardDocument({ title: 'Axes' }), [
      {
        op: 'upsert',
        element: {
          id: 'sec',
          type: 'section',
          title: 'Chart',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'axis',
          type: 'connector',
          sectionId: 'sec',
          start: { kind: 'point', x: 50, y: 350 },
          end: { kind: 'point', x: 550, y: 350 },
          routing: 'straight',
        },
      },
    ]);
    expect(resolveCaptureRegion(freeBoard, [], { kind: 'ids', ids: ['axis'] }, 0)).toEqual({
      x: 50,
      y: 350,
      width: 500,
      height: 1,
    });
    expect(resolveCaptureRegion(freeBoard, ['axis'], { kind: 'selected' }, 10)).toEqual({
      x: 40,
      y: 340,
      width: 520,
      height: 21,
    });
    expect(resolveCaptureRegion(freeBoard, [], { kind: 'section', sectionId: 'sec' }, 0)).toEqual({
      x: 0,
      y: 0,
      width: 550,
      height: 350,
    });
    expect(resolveCaptureRegion(freeBoard, [], { kind: 'all' }, 0)).toEqual({
      x: 0,
      y: 0,
      width: 550,
      height: 350,
    });
  });

  it('returns default canvas region for an empty board and throws on invalid targets', () => {
    const empty = createBoardDocument({ title: 'Empty' });
    expect(resolveCaptureRegion(empty, [], { kind: 'all' })).toEqual({
      x: -400,
      y: -300,
      width: 800,
      height: 600,
    });
    expect(() => resolveCaptureRegion(board, [], { kind: 'section', sectionId: 'a' })).toThrow(
      /section "a"/,
    );
    expect(() => resolveCaptureRegion(board, [], { kind: 'ids', ids: ['missing'] })).toThrow(
      /element "missing"/,
    );
    expect(() => resolveCaptureRegion(board, [], { kind: 'selected' })).toThrow(
      /no elements are currently selected/,
    );
  });

  it('validates mutually exclusive target flags and numeric ranges', () => {
    expect(() => parseCaptureOptions({ section: 'sec1', rect: '0,0,100,100' })).toThrow(
      /at most one/,
    );
    expect(() => parseCaptureOptions({ rect: '0,0,-10,100' })).toThrow(/width > 0/);
    expect(() => parseCaptureOptions({ padding: '-1' })).toThrow(/--padding/);
    expect(() => parseCaptureOptions({ scale: '5' })).toThrow(/--scale/);
    expect(() => parseCaptureOptions({ width: '32' })).toThrow(/--width/);
    expect(() => parseCaptureOptions({ out: '   ' })).toThrow(/--out/);
    expect(() => parseCaptureOptions({ 'chrome-path': '' })).toThrow(/--chrome-path/);
  });

  it('computes responsive viewport dimensions and builds capture URLs', () => {
    expect(computeCaptureViewport({ x: 0, y: 0, width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600,
    });
    expect(computeCaptureViewport({ x: 0, y: 0, width: 2880, height: 1440 })).toEqual({
      width: 1440,
      height: 720,
    });
    expect(computeCaptureViewport({ x: 0, y: 0, width: 200, height: 100 })).toEqual({
      width: 320,
      height: 160,
    });
    expect(computeCaptureViewport({ x: 0, y: 0, width: 800, height: 400 }, 1000)).toEqual({
      width: 1000,
      height: 500,
    });
    expect(
      buildCaptureUrl('http://127.0.0.1:43817/b/board_1', {
        x: 10,
        y: -20,
        width: 300,
        height: 200,
      }),
    ).toBe('http://127.0.0.1:43817/b/board_1?capture=1&x=10&y=-20&w=300&h=200');
  });
});

describe('wb screenshot CLI', () => {
  it('captures a board region via CDP, writes PNG, and supports --focused and --selected', async () => {
    const { url } = await startTestServer();
    const dir = await makeTempDir();
    const { scriptPath, logFile } = await createFakeChrome(dir);
    const env = { WB_SERVER_URL: url, WB_CHROME_PATH: scriptPath };

    const createdRes = await runCli(['create', '--title', 'Shot Test'], { ...env });
    expect(createdRes.code).toBe(0);
    const boardId = (JSON.parse(createdRes.stdout) as { board: { id: string } }).board.id;

    const applyRes = await runCli(
      [
        'apply',
        boardId,
        '--ops',
        JSON.stringify([
          {
            op: 'upsert',
            element: {
              id: 'n1',
              type: 'sticky',
              text: 'One',
              x: 50,
              y: 60,
              width: 200,
              height: 120,
            },
          },
          {
            op: 'upsert',
            element: {
              id: 'n2',
              type: 'sticky',
              text: 'Two',
              x: 500,
              y: 60,
              width: 200,
              height: 120,
            },
          },
        ]),
      ],
      env,
    );
    expect(applyRes.code).toBe(0);

    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve()).once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'subscribe', boardId }));
    ws.send(JSON.stringify({ type: 'focus', boardId }));
    ws.send(JSON.stringify({ type: 'selection', boardId, selectedIds: ['n2'] }));
    await vi.waitFor(async () => {
      const res = await fetch(`${url}/api/boards/focused`);
      expect(res.ok).toBe(true);
      const state = (await res.json()) as { board: { id: string }; selectedIds: string[] };
      expect(state.board.id).toBe(boardId);
      expect(state.selectedIds).toEqual(['n2']);
    });

    try {
      const outPath = path.join(dir, 'nested', 'selected.png');
      const shotRes = await runCli(
        ['screenshot', '--focused', '--selected', '--padding', '20', '--scale', '2', '-o', outPath],
        env,
      );
      expect({ code: shotRes.code, stderr: shotRes.stderr }).toEqual({ code: 0, stderr: '' });
      const output = JSON.parse(shotRes.stdout) as {
        path: string;
        boardId: string;
        width: number;
        height: number;
        scale: number;
        region: { x: number; y: number; width: number; height: number };
      };
      expect(output).toEqual({
        path: outPath,
        boardId,
        width: 640,
        height: 426,
        scale: 2,
        region: { x: 480, y: 40, width: 240, height: 160 },
      });

      const pngBytes = await readFile(outPath);
      expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

      const log = JSON.parse(await readFile(logFile, 'utf8')) as FakeChromeLog;
      const navigate = log.commands.find((c) => c.method === 'Page.navigate');
      expect(navigate?.params.url).toBe(`${url}/b/${boardId}?capture=1&x=480&y=40&w=240&h=160`);
      const metrics = log.commands.find((c) => c.method === 'Emulation.setDeviceMetricsOverride');
      expect(metrics?.params).toEqual({
        width: 320,
        height: 213,
        deviceScaleFactor: 2,
        mobile: false,
      });
    } finally {
      ws.close();
    }
  });

  it('reports page capture errors and missing browser paths cleanly', async () => {
    const { url } = await startTestServer();
    const dir = await makeTempDir();
    const { scriptPath } = await createFakeChrome(dir, { mode: 'error' });
    const env = { WB_SERVER_URL: url, WB_CHROME_PATH: scriptPath };

    const createdRes = await runCli(['create', '--title', 'Err Test'], env);
    const boardId = (JSON.parse(createdRes.stdout) as { board: { id: string } }).board.id;

    const failed = await runCli(['screenshot', boardId], env);
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stderr)).toEqual({
      error: 'capture failed: simulated page failure',
    });

    const missingChrome = await runCli(
      ['screenshot', boardId, '--chrome-path', path.join(dir, 'does-not-exist')],
      env,
    );
    expect(missingChrome.code).toBe(1);
    expect((JSON.parse(missingChrome.stderr) as { error: string }).error).toContain(
      'Chrome/Chromium executable not found',
    );
  });

  it('recovers from transient navigation context loss and fails fast on Page.navigate errorText', async () => {
    const { url } = await startTestServer();
    const dir = await makeTempDir();
    const transient = await createFakeChrome(dir, { mode: 'transient-context' });
    const createdRes = await runCli(['create', '--title', 'Transient'], { WB_SERVER_URL: url });
    const boardId = (JSON.parse(createdRes.stdout) as { board: { id: string } }).board.id;

    const outPath = path.join(dir, 'recovered.png');
    const recovered = await runCli(['screenshot', boardId, '-o', outPath], {
      WB_SERVER_URL: url,
      WB_CHROME_PATH: transient.scriptPath,
    });
    expect({ code: recovered.code, stderr: recovered.stderr }).toEqual({ code: 0, stderr: '' });
    const pngBytes = await readFile(outPath);
    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const navErrDir = await makeTempDir();
    const navErr = await createFakeChrome(navErrDir, { mode: 'nav-error' });
    const failed = await runCli(['screenshot', boardId], {
      WB_SERVER_URL: url,
      WB_CHROME_PATH: navErr.scriptPath,
    });
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stderr)).toEqual({
      error: 'failed to load board page: net::ERR_CONNECTION_REFUSED',
    });
  });
});
