import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  findChromiumBinary,
  headlessShellRelativePaths,
  LINUX_SYSTEM_NAMES,
  MAC_SYSTEM_BROWSERS,
  orderMacSystemBrowsers,
  readMacChromeDefaultBrowserPolicy,
  testingChromeRelativePaths,
  WIN_SYSTEM_RELATIVE_PATHS,
} from '../../src/cli/browserDiscovery';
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

  it('expands capture region to keep outer connector labels from being clipped', () => {
    const { board: corridorBoard } = applyOperations(createBoardDocument({ title: 'Corridor' }), [
      {
        op: 'upsert',
        element: { id: 'top', type: 'shape', text: 'Top', x: 100, y: 0, width: 160, height: 80 },
      },
      {
        op: 'upsert',
        element: {
          id: 'bottom',
          type: 'shape',
          text: 'Bottom',
          x: 100,
          y: 300,
          width: 160,
          height: 80,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'outer_edge',
          type: 'connector',
          start: { kind: 'box', id: 'top', side: 'left' },
          end: { kind: 'box', id: 'bottom', side: 'left' },
          waypoint: { axis: 'x', values: [20] },
          label: 'Wide Left Label',
        },
      },
    ]);
    const region = resolveCaptureRegion(corridorBoard, [], { kind: 'all' }, 0);
    // The vertical corridor sits at x=20, so the centered label extends to the left of x=20.
    expect(region.x).toBeLessThan(20);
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

async function touchFile(
  filePath: string,
  options: { content?: string; executable?: boolean } = {},
): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, options.content ?? '', 'utf8');
  await chmod(filePath, options.executable ? 0o755 : 0o644);
  return filePath;
}

async function touchExecutable(filePath: string): Promise<string> {
  return touchFile(filePath, { executable: true });
}

describe('browserDiscovery pure ordering', () => {
  it('demotes both Google Chrome and Google Chrome Canary when macOS Chrome policy is enabled', () => {
    expect(MAC_SYSTEM_BROWSERS.map((b) => path.basename(b.path))).toEqual([
      'Chromium',
      'Google Chrome',
      'Google Chrome Canary',
      'Brave Browser',
      'Microsoft Edge',
    ]);
    expect(orderMacSystemBrowsers(MAC_SYSTEM_BROWSERS, false)).toEqual(MAC_SYSTEM_BROWSERS);
    expect(
      orderMacSystemBrowsers(MAC_SYSTEM_BROWSERS, true).map((b) => path.basename(b.path)),
    ).toEqual([
      'Chromium',
      'Brave Browser',
      'Microsoft Edge',
      'Google Chrome',
      'Google Chrome Canary',
    ]);
  });

  it('keeps Google Chrome first in Linux and Windows system browser tables', () => {
    expect(LINUX_SYSTEM_NAMES[0]).toBe('google-chrome');
    expect(WIN_SYSTEM_RELATIVE_PATHS[0]).toBe('Google/Chrome/Application/chrome.exe');
  });

  it('matches only host-compatible architectures for cached headless and testing binaries', () => {
    expect(headlessShellRelativePaths('darwin', 'x64').join('\n')).not.toContain('arm64');
    expect(headlessShellRelativePaths('darwin', 'arm64').join('\n')).not.toContain('x64');
    expect(testingChromeRelativePaths('darwin', 'x64').join('\n')).not.toContain('arm64');
    expect(testingChromeRelativePaths('darwin', 'arm64').join('\n')).not.toContain('x64');

    expect(headlessShellRelativePaths('linux', 'arm64')).toEqual([
      'chrome-headless-shell-linux-arm64/chrome-headless-shell',
      'chrome-linux/headless_shell',
    ]);
    expect(testingChromeRelativePaths('linux', 'arm64')).toEqual([
      'chrome-linux-arm64/chrome',
      'chrome-linux/chrome',
    ]);
    expect(headlessShellRelativePaths('linux', 'x64')).toEqual([
      'chrome-headless-shell-linux64/chrome-headless-shell',
      'chrome-linux/headless_shell',
    ]);
    expect(testingChromeRelativePaths('linux', 'x64')).toEqual([
      'chrome-linux64/chrome',
      'chrome-linux/chrome',
    ]);
  });
});

describe('findChromiumBinary', () => {
  it('prefers dedicated headless shells and Chrome for Testing over macOS system browsers, picking newest complete versions', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const appsDir = path.join(root, 'Applications');
    const chrome = await touchExecutable(
      path.join(appsDir, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
    );
    const brave = await touchExecutable(
      path.join(appsDir, 'Brave Browser.app/Contents/MacOS/Brave Browser'),
    );
    const macSystemBrowsers = [
      { path: chrome, usesGoogleChromePolicy: true },
      { path: brave, usesGoogleChromePolicy: false },
    ];
    const baseOpts = {
      platform: 'darwin' as const,
      arch: 'arm64',
      env: { PATH: '' },
      homeDir,
      managedPrefsRoot: path.join(root, 'managed'),
      macSystemBrowsers,
      isChromeDefaultBrowserPolicyEnabled: () => false,
    };

    // Only system browsers present: picks Google Chrome.
    expect(findChromiumBinary(undefined, baseOpts)).toBe(chrome);

    // Puppeteer Chrome for Testing beats system Google Chrome; newest version wins.
    await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome/mac_arm-122.0.6261.111/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ),
    );
    const puppeteerNewChrome = await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome/mac_arm-131.0.6778.204/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ),
    );
    expect(findChromiumBinary(undefined, baseOpts)).toBe(puppeteerNewChrome);

    // Incomplete Playwright dir (missing INSTALLATION_COMPLETE) is ignored.
    const incompletePwDir = path.join(homeDir, 'Library/Caches/ms-playwright/chromium-1300');
    await touchExecutable(
      path.join(
        incompletePwDir,
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ),
    );
    expect(findChromiumBinary(undefined, baseOpts)).toBe(puppeteerNewChrome);

    // Complete Playwright Chrome for Testing beats Puppeteer Chrome for Testing.
    const pwChromeDir = path.join(homeDir, 'Library/Caches/ms-playwright/chromium-1259');
    await touchFile(path.join(pwChromeDir, 'INSTALLATION_COMPLETE'));
    const pwChrome = await touchExecutable(
      path.join(
        pwChromeDir,
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ),
    );
    expect(findChromiumBinary(undefined, baseOpts)).toBe(pwChrome);

    // Puppeteer chrome-headless-shell beats Chrome for Testing; newest version wins.
    await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome-headless-shell/mac_arm-122.0.6261.111/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      ),
    );
    const puppeteerNewShell = await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome-headless-shell/mac_arm-156.0.8078.47/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      ),
    );
    expect(findChromiumBinary(undefined, baseOpts)).toBe(puppeteerNewShell);

    // Complete Playwright headless shell beats Puppeteer headless shell; numeric sort beats lexicographic (1259 > 999).
    const pwOldShellDir = path.join(
      homeDir,
      'Library/Caches/ms-playwright/chromium_headless_shell-999',
    );
    await touchFile(path.join(pwOldShellDir, 'INSTALLATION_COMPLETE'));
    await touchExecutable(
      path.join(pwOldShellDir, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'),
    );
    const pwNewShellDir = path.join(
      homeDir,
      'Library/Caches/ms-playwright/chromium_headless_shell-1259',
    );
    await touchFile(path.join(pwNewShellDir, 'INSTALLATION_COMPLETE'));
    const pwNewShell = await touchExecutable(
      path.join(pwNewShellDir, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'),
    );
    expect(findChromiumBinary(undefined, baseOpts)).toBe(pwNewShell);

    // PLAYWRIGHT_BROWSERS_PATH=0 skips shared Playwright cache and falls through to Puppeteer.
    expect(
      findChromiumBinary(undefined, {
        ...baseOpts,
        env: { PATH: '', PLAYWRIGHT_BROWSERS_PATH: '0' },
      }),
    ).toBe(puppeteerNewShell);

    // chrome-headless-shell in PATH beats caches.
    const binDir = path.join(root, 'bin');
    const pathShell = await touchExecutable(path.join(binDir, 'chrome-headless-shell'));
    expect(findChromiumBinary(undefined, { ...baseOpts, env: { PATH: binDir } })).toBe(pathShell);

    // Explicit path / WB_CHROME_PATH always wins.
    expect(findChromiumBinary(brave, { ...baseOpts, env: { PATH: binDir } })).toBe(brave);
    expect(
      findChromiumBinary(undefined, { ...baseOpts, env: { PATH: binDir, WB_CHROME_PATH: chrome } }),
    ).toBe(chrome);
  });

  it('skips directories, non-executable files, and mismatched-architecture binaries', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const binDir = path.join(root, 'bin');

    // Directory with the same name as chrome-headless-shell in PATH must be skipped.
    await mkdir(path.join(binDir, 'chrome-headless-shell'), { recursive: true });

    // Non-executable cached binary must be skipped (POSIX).
    const pwDir = path.join(homeDir, 'Library/Caches/ms-playwright/chromium_headless_shell-1300');
    await touchFile(path.join(pwDir, 'INSTALLATION_COMPLETE'));
    await touchFile(path.join(pwDir, 'chrome-headless-shell-mac-x64/chrome-headless-shell'), {
      executable: false,
    });

    // Newer arm64 cache on Intel Mac must be skipped in favor of older x64 cache.
    await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome-headless-shell/mac_arm-156.0.0.0/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      ),
    );
    const x64Shell = await touchExecutable(
      path.join(
        homeDir,
        '.cache/puppeteer/chrome-headless-shell/mac-131.0.0.0/chrome-headless-shell-mac-x64/chrome-headless-shell',
      ),
    );

    expect(
      findChromiumBinary(undefined, {
        platform: 'darwin',
        arch: 'x64',
        env: { PATH: binDir },
        homeDir,
        macSystemBrowsers: [],
      }),
    ).toBe(x64Shell);
  });

  it('demotes macOS Google Chrome and Canary behind other browsers when DefaultBrowserSettingEnabled policy is true', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const appsDir = path.join(root, 'Applications');
    const chrome = await touchExecutable(
      path.join(appsDir, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
    );
    const canary = await touchExecutable(
      path.join(appsDir, 'Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'),
    );
    const brave = await touchExecutable(
      path.join(appsDir, 'Brave Browser.app/Contents/MacOS/Brave Browser'),
    );
    const managedPrefsRoot = path.join(root, 'Managed Preferences');

    const observedPlistPaths: string[] = [];
    const baseOpts = {
      platform: 'darwin' as const,
      arch: 'arm64',
      env: { PATH: '' },
      homeDir,
      username: 'alice',
      managedPrefsRoot,
      macSystemBrowsers: [
        { path: chrome, usesGoogleChromePolicy: true },
        { path: canary, usesGoogleChromePolicy: true },
        { path: brave, usesGoogleChromePolicy: false },
      ],
    };

    expect(
      findChromiumBinary(undefined, {
        ...baseOpts,
        isChromeDefaultBrowserPolicyEnabled: (paths) => {
          observedPlistPaths.push(...paths);
          return true;
        },
      }),
    ).toBe(brave);
    expect(observedPlistPaths).toEqual([
      path.join(managedPrefsRoot, 'com.google.Chrome.plist'),
      path.join(managedPrefsRoot, 'alice', 'com.google.Chrome.plist'),
    ]);

    // Still falls back to Google Chrome if only Chrome-policy browsers exist.
    expect(
      findChromiumBinary(undefined, {
        ...baseOpts,
        macSystemBrowsers: [
          { path: chrome, usesGoogleChromePolicy: true },
          { path: canary, usesGoogleChromePolicy: true },
        ],
        isChromeDefaultBrowserPolicyEnabled: () => true,
      }),
    ).toBe(chrome);
  });

  it('reads macOS managed preference plists (machine and user) for true, false, and missing keys', async () => {
    const root = await makeTempDir();
    const machinePlist = path.join(root, 'com.google.Chrome.plist');
    const userPlist = path.join(root, 'alice', 'com.google.Chrome.plist');

    // Use real /usr/bin/plutil on macOS; use an in-process XML extractor on non-macOS CI.
    const reader =
      process.platform === 'darwin'
        ? undefined
        : (plistPath: string) => {
            const xml = readFileSync(plistPath, 'utf8');
            return /<key>DefaultBrowserSettingEnabled<\/key>\s*<(true|false)\/>/.exec(xml)?.[1];
          };

    // Missing plists -> false.
    expect(readMacChromeDefaultBrowserPolicy([machinePlist, userPlist], reader)).toBe(false);

    // Machine plist false, user plist true -> true.
    await touchFile(machinePlist, {
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>DefaultBrowserSettingEnabled</key><false/>
</dict></plist>`,
    });
    await touchFile(userPlist, {
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>DefaultBrowserSettingEnabled</key><true/>
  <key>UnrelatedDate</key><date>2026-01-01T00:00:00Z</date>
</dict></plist>`,
    });
    expect(readMacChromeDefaultBrowserPolicy([machinePlist, userPlist], reader)).toBe(true);

    // Missing key in both plists -> false.
    const emptyPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict/></plist>`;
    await touchFile(machinePlist, { content: emptyPlist });
    await touchFile(userPlist, { content: emptyPlist });
    expect(readMacChromeDefaultBrowserPolicy([machinePlist, userPlist], reader)).toBe(false);
  });

  it('keeps system browsers first on Linux and Windows and falls back to caches when absent', async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, 'home');
    const binDir = path.join(root, 'bin');
    const pwDir = path.join(root, 'custom-pw');
    const pupDir = path.join(root, 'custom-pup');

    // Linux arm64: cached linux-arm64 works as fallback when no system browser is in PATH.
    const linuxArmPw = path.join(pwDir, 'chromium_headless_shell-1200');
    await touchFile(path.join(linuxArmPw, 'INSTALLATION_COMPLETE'));
    const linuxArmShell = await touchExecutable(
      path.join(linuxArmPw, 'chrome-headless-shell-linux-arm64/chrome-headless-shell'),
    );
    expect(
      findChromiumBinary(undefined, {
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        env: { PATH: binDir, PLAYWRIGHT_BROWSERS_PATH: pwDir },
      }),
    ).toBe(linuxArmShell);

    // Once system google-chrome is present on Linux, system browser wins over cache.
    const systemChrome = await touchExecutable(path.join(binDir, 'google-chrome'));
    expect(
      findChromiumBinary(undefined, {
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        env: { PATH: binDir, PLAYWRIGHT_BROWSERS_PATH: pwDir },
      }),
    ).toBe(systemChrome);

    // Windows x64: falls back to Puppeteer cache when no system Chrome is installed.
    const winShell = await touchExecutable(
      path.join(
        pupDir,
        'chrome-headless-shell/win64-131.0.0.0/chrome-headless-shell-win64/chrome-headless-shell.exe',
      ),
    );
    expect(
      findChromiumBinary(undefined, {
        platform: 'win32',
        arch: 'x64',
        homeDir,
        env: { PATH: '', PLAYWRIGHT_BROWSERS_PATH: '0', PUPPETEER_CACHE_DIR: pupDir },
      }),
    ).toBe(winShell);

    // Once system Chrome is present on Windows, system Chrome wins over cache.
    const programFiles = path.join(root, 'ProgramFiles');
    const winChrome = await touchExecutable(
      path.join(programFiles, 'Google/Chrome/Application/chrome.exe'),
    );
    expect(
      findChromiumBinary(undefined, {
        platform: 'win32',
        arch: 'x64',
        homeDir,
        env: {
          PATH: '',
          PROGRAMFILES: programFiles,
          PLAYWRIGHT_BROWSERS_PATH: '0',
          PUPPETEER_CACHE_DIR: pupDir,
        },
      }),
    ).toBe(winChrome);
  });
});
