import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolvePort } from '../server/run';
import { resolveDataDir } from '../server/store';
import { CliError } from './errors';

// `src/cli/` and `dist/cli/` are both two levels below the package root.
const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const START_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 100;
const HEALTH_TIMEOUT_MS = 2000;

export class ApiClient {
  private constructor(readonly baseUrl: string) {}

  /** Starts a local server first if none is running, unless `WB_SERVER_URL` or `autostart: false` forbids it. */
  static async connect({ autostart }: { autostart: boolean }): Promise<ApiClient> {
    const serverUrl = process.env.WB_SERVER_URL;
    const baseUrl = (serverUrl || `http://127.0.0.1:${resolvePort()}`).replace(/\/+$/, '');
    if (!(await isServerUp(baseUrl))) {
      if (serverUrl || !autostart) {
        throw new CliError(`no whiteboard server at ${baseUrl}; start one with "wb serve"`);
      }
      await startServer(baseUrl);
    }
    return new ApiClient(baseUrl);
  }

  boardUrl(boardId: string): string {
    return `${this.baseUrl}/b/${encodeURIComponent(boardId)}`;
  }

  async request(method: string, pathname: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new CliError(`unexpected response from ${describeRequest(method, pathname)}`, { status: response.status });
    }
    if (!response.ok) {
      const { error, ...details } = payload as { error?: string };
      throw new CliError(error ?? `${describeRequest(method, pathname)} failed`, { status: response.status, ...details });
    }
    return payload;
  }
}

function describeRequest(method: string, pathname: string): string {
  return `${method} ${pathname}`;
}

/** Throws if something other than a whiteboard server answers, because starting one there cannot work. */
async function isServerUp(baseUrl: string): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
  } catch {
    return false;
  }
  const health = (await response.json().catch(() => null)) as { ok?: unknown; version?: unknown } | null;
  if (health?.ok === true && typeof health.version === 'string') return true;
  throw new CliError(`${baseUrl} is in use by something else; choose another port with WB_PORT`);
}

async function startServer(baseUrl: string): Promise<void> {
  const dataDir = resolveDataDir();
  const logFile = path.join(dataDir, 'server.log');
  const builtServer = path.join(PACKAGE_ROOT, 'dist/server/index.js');
  const args = existsSync(builtServer)
    ? [builtServer]
    : ['--import', 'tsx', path.join(PACKAGE_ROOT, 'src/server/cli-entry.ts')];

  mkdirSync(dataDir, { recursive: true });
  const log = openSync(logFile, 'a');
  const child = spawn(process.execPath, args, {
    // Node resolves `--import tsx` from the working directory.
    cwd: PACKAGE_ROOT,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, WB_DATA_DIR: dataDir },
  });
  let spawnError: Error | undefined;
  child.once('error', (error) => {
    spawnError = error;
  });
  child.unref();
  closeSync(log);

  // Keeps polling even if the child exits: a server started by another `wb` at the same moment may own the port.
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && !spawnError) {
    if (await isServerUp(baseUrl)) return;
    await sleep(POLL_INTERVAL_MS);
  }
  throw new CliError(`the server did not start at ${baseUrl}: ${spawnError?.message ?? `see ${logFile}`}`);
}
