import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CliError } from './errors';

const LAUNCH_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 40;
const CLOSE_GRACE_MS = 500;
const SHUTDOWN_WAIT_MS = 2_000;

const MAC_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const LINUX_NAMES = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'brave-browser',
  'microsoft-edge',
];

const WIN_RELATIVE_PATHS = [
  'Google/Chrome/Application/chrome.exe',
  'Chromium/Application/chrome.exe',
  'BraveSoftware/Brave-Browser/Application/brave.exe',
  'Microsoft/Edge/Application/msedge.exe',
];

const CAPTURE_READY_EXPRESSION = `(() => {
  if (location.href === 'about:blank') return { status: 'pending' };
  const ds = document.documentElement.dataset;
  if (ds.wbCapture === 'ready') return { status: 'ready' };
  if (ds.wbCapture === 'error') {
    return { status: 'error', message: ds.wbCaptureError || 'failed to load board' };
  }
  if (document.readyState === 'complete' && !document.getElementById('root')) {
    const text = (document.body && document.body.innerText ? document.body.innerText : '').trim();
    return { status: 'error', message: text.slice(0, 200) || 'board page failed to load' };
  }
  return { status: 'pending' };
})()`;

const CdpResponseSchema = z.object({
  id: z.number(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

const CaptureProbeSchema = z.object({
  result: z
    .object({
      value: z
        .discriminatedUnion('status', [
          z.object({ status: z.literal('ready') }),
          z.object({ status: z.literal('pending') }),
          z.object({ status: z.literal('error'), message: z.string().optional() }),
        ])
        .optional(),
    })
    .optional(),
});

const TRANSIENT_CONTEXT_ERROR =
  /Execution context was destroyed|Cannot find context with specified id/;

export interface ScreenshotRequest {
  url: string;
  width: number;
  height: number;
  scale: number;
  outPath: string;
  chromePath?: string;
}

function findInPath(names: string[]): string | undefined {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function findWindowsBrowser(): string | undefined {
  const roots = [
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.LOCALAPPDATA,
  ].filter((value): value is string => Boolean(value));
  for (const root of roots) {
    for (const rel of WIN_RELATIVE_PATHS) {
      const candidate = path.join(root, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function findChromiumBinary(explicitPath?: string): string {
  const requested = explicitPath ?? process.env.WB_CHROME_PATH;
  if (requested !== undefined) {
    if (!existsSync(requested)) {
      throw new CliError(`Chrome/Chromium executable not found at "${requested}"`);
    }
    return requested;
  }
  const found =
    process.platform === 'darwin'
      ? MAC_CANDIDATES.find((candidate) => existsSync(candidate))
      : process.platform === 'win32'
        ? findWindowsBrowser()
        : findInPath(LINUX_NAMES);
  if (found) return found;
  throw new CliError(
    'no Chrome/Chromium browser found; install Chrome or pass --chrome-path / WB_CHROME_PATH',
  );
}

function buildChromeArgs(userDataDir: string): string[] {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
  ];
  if (process.platform === 'linux' && process.getuid?.() === 0) {
    args.push('--no-sandbox');
  }
  args.push('about:blank');
  return args;
}

async function launchChrome(
  binary: string,
  userDataDir: string,
): Promise<{ child: ChildProcess; wsUrl: string }> {
  const child = spawn(binary, buildChromeArgs(userDataDir), {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const onData = (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (match?.[1]) finish(undefined, match[1]);
    };
    const finish = (error?: Error, wsUrl?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stderr?.off('data', onData);
      if (error || !wsUrl) {
        child.kill('SIGTERM');
        reject(error ?? new CliError('browser failed to expose DevTools URL'));
      } else {
        resolve({ child, wsUrl });
      }
    };
    const timer = setTimeout(() => {
      finish(new CliError(`browser did not start within ${LAUNCH_TIMEOUT_MS}ms`));
    }, LAUNCH_TIMEOUT_MS);

    child.stderr?.on('data', onData);
    child.once('error', (error) => {
      finish(new CliError(`failed to launch browser "${binary}": ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      const tail = stderr.trim().slice(-300);
      const detail = tail ? `: ${tail}` : '';
      finish(
        new CliError(
          `browser exited before DevTools was ready (code=${String(code)}, signal=${String(signal)})${detail}`,
        ),
      );
    });
  });
}

class CdpClient {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event) => this.handleMessage(event.data));
    ws.addEventListener('close', () => this.rejectAll(new CliError('DevTools connection closed')));
  }

  static connect(wsUrl: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new CliError(`timed out connecting to DevTools at ${wsUrl}`));
      }, CONNECT_TIMEOUT_MS);
      const onOpen = () => {
        clearTimeout(timer);
        ws.removeEventListener('error', onError);
        resolve(new CdpClient(ws));
      };
      const onError = () => {
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        reject(new CliError(`failed to connect to DevTools at ${wsUrl}`));
      };
      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new CliError('DevTools connection is not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = CdpResponseSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const entry = this.pending.get(parsed.data.id);
    if (!entry) return;
    this.pending.delete(parsed.data.id);
    if (parsed.data.error) {
      entry.reject(new CliError(`DevTools error: ${parsed.data.error.message ?? 'unknown error'}`));
    } else {
      entry.resolve(parsed.data.result ?? {});
    }
  }

  private rejectAll(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }
}

function readStringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || !value) {
    throw new CliError(`unexpected DevTools response: missing "${key}"`);
  }
  return value;
}

type ProbeState = { kind: 'ready' } | { kind: 'pending' } | { kind: 'error'; message: string };

async function probeCaptureState(cdp: CdpClient, sessionId: string): Promise<ProbeState> {
  let evaluated: Record<string, unknown>;
  try {
    evaluated = await cdp.send(
      'Runtime.evaluate',
      { expression: CAPTURE_READY_EXPRESSION, returnByValue: true },
      sessionId,
    );
  } catch (error) {
    if (error instanceof CliError && TRANSIENT_CONTEXT_ERROR.test(error.message)) {
      return { kind: 'pending' };
    }
    throw error;
  }
  const parsed = CaptureProbeSchema.safeParse(evaluated);
  const value = parsed.success ? parsed.data.result?.value : undefined;
  if (value?.status === 'ready') return { kind: 'ready' };
  if (value?.status === 'error') {
    return { kind: 'error', message: value.message ?? 'board page reported an error' };
  }
  return { kind: 'pending' };
}

async function waitForCaptureReady(cdp: CdpClient, sessionId: string): Promise<void> {
  const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await probeCaptureState(cdp, sessionId);
    if (state.kind === 'ready') return;
    if (state.kind === 'error') throw new CliError(`capture failed: ${state.message}`);
    await sleep(POLL_INTERVAL_MS);
  }
  throw new CliError(`timed out waiting for board to render (${CAPTURE_TIMEOUT_MS}ms)`);
}

async function raceWithTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  const ac = new AbortController();
  try {
    await Promise.race([
      promise.catch(() => undefined),
      sleep(ms, undefined, { signal: ac.signal }).catch(() => undefined),
    ]);
  } finally {
    ac.abort();
  }
}

async function stopChrome(child: ChildProcess, cdp?: CdpClient): Promise<void> {
  const exited =
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolve) => child.once('exit', () => resolve()));
  if (cdp) {
    await raceWithTimeout(cdp.send('Browser.close'), CLOSE_GRACE_MS);
    cdp.close();
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  await raceWithTimeout(exited, CLOSE_GRACE_MS);
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await raceWithTimeout(exited, SHUTDOWN_WAIT_MS);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await raceWithTimeout(exited, CLOSE_GRACE_MS);
  }
}

export async function capturePageScreenshot(request: ScreenshotRequest): Promise<void> {
  const binary = findChromiumBinary(request.chromePath);
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'wb-chrome-'));
  let child: ChildProcess | undefined;
  let cdp: CdpClient | undefined;
  try {
    const launched = await launchChrome(binary, userDataDir);
    child = launched.child;
    cdp = await CdpClient.connect(launched.wsUrl);

    const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const targetId = readStringField(target, 'targetId');
    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = readStringField(attached, 'sessionId');

    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: request.width,
        height: request.height,
        deviceScaleFactor: request.scale,
        mobile: false,
      },
      sessionId,
    );
    const nav = await cdp.send('Page.navigate', { url: request.url }, sessionId);
    if (typeof nav.errorText === 'string' && nav.errorText) {
      throw new CliError(`failed to load board page: ${nav.errorText}`);
    }
    await waitForCaptureReady(cdp, sessionId);

    const shot = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true },
      sessionId,
    );
    const pngBase64 = readStringField(shot, 'data');
    await mkdir(path.dirname(request.outPath), { recursive: true });
    await writeFile(request.outPath, Buffer.from(pngBase64, 'base64'));
  } finally {
    if (child) await stopChrome(child, cdp);
    await rm(userDataDir, { recursive: true, force: true });
  }
}
