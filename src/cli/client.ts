import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { ApiErrorResponseSchema, HealthResponseSchema } from '../shared/index';
import { resolvePortConfig } from '../server/run';
import { isProcessAlive, readServerInfo, withStartLock } from '../server/runtime';
import { resolveDataDir } from '../server/store';
import { CliError } from './errors';

const MODULE_PATH = fileURLToPath(import.meta.url);
// `src/cli/` and `dist/cli/` are both two levels below the package root.
const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const START_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 100;
const HEALTH_TIMEOUT_MS = 2000;

type ProbeStatus = 'whiteboard' | 'other' | 'down';

export class ApiClient {
  private constructor(readonly baseUrl: string) {}

  /** Starts a local server first if none is running, unless `WB_SERVER_URL` or `autostart: false` forbids it. */
  static async connect({ autostart }: { autostart: boolean }): Promise<ApiClient> {
    const serverUrl = process.env.WB_SERVER_URL;
    const portConfig = serverUrl ? null : resolvePortConfig();
    const fixedUrl = serverUrl
      ? serverUrl.replace(/\/+$/, '')
      : portConfig?.explicit
        ? `http://127.0.0.1:${portConfig.port}`
        : null;

    if (fixedUrl) {
      if (!(await isFixedServerUp(fixedUrl))) {
        if (serverUrl || !autostart) {
          throw new CliError(`no whiteboard server at ${fixedUrl}; start one with "wb serve"`);
        }
        const dataDir = resolveDataDir();
        const existing = await discoverRunningServer(dataDir);
        if (existing && existing !== fixedUrl) {
          throw new CliError(
            `data directory "${dataDir}" is already served at ${existing} (requested ${fixedUrl})`,
          );
        }
        await startServer(
          dataDir,
          async () => ((await isFixedServerUp(fixedUrl)) ? fixedUrl : null),
          ` at ${fixedUrl}`,
        );
      }
      return new ApiClient(fixedUrl);
    }

    const dataDir = resolveDataDir();
    const discovered = await discoverRunningServer(dataDir);
    if (discovered) return new ApiClient(discovered);

    if (!autostart) {
      throw new CliError(`no whiteboard server running for ${dataDir}; start one with "wb serve"`);
    }

    const startedUrl = await withStartLock(dataDir, START_TIMEOUT_MS, async () => {
      const existing = await discoverRunningServer(dataDir);
      if (existing) return existing;
      return startServer(dataDir, () => discoverRunningServer(dataDir));
    });
    return new ApiClient(startedUrl);
  }

  boardUrl(boardId: string): string {
    return `${this.baseUrl}/b/${encodeURIComponent(boardId)}`;
  }

  async request<S extends z.ZodType>(
    method: string,
    pathname: string,
    schema: S,
    body?: unknown,
  ): Promise<z.output<S>> {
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
      throw new CliError(`unexpected response from ${describeRequest(method, pathname)}`, {
        status: response.status,
      });
    }
    if (!response.ok) {
      const parsedError = ApiErrorResponseSchema.safeParse(payload);
      if (parsedError.success) {
        const { error, ...details } = parsedError.data;
        throw new CliError(error ?? `${describeRequest(method, pathname)} failed`, {
          status: response.status,
          ...details,
        });
      }
      throw new CliError(`${describeRequest(method, pathname)} failed`, {
        status: response.status,
      });
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new CliError(`malformed response from ${describeRequest(method, pathname)}`, {
        status: response.status,
      });
    }
    return parsed.data;
  }
}

function describeRequest(method: string, pathname: string): string {
  return `${method} ${pathname}`;
}

async function probeServer(baseUrl: string): Promise<ProbeStatus> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch {
    return 'down';
  }
  const health: unknown = await response.json().catch(() => null);
  return HealthResponseSchema.safeParse(health).success ? 'whiteboard' : 'other';
}

/** Throws if something other than a whiteboard server answers, because starting one there cannot work. */
async function isFixedServerUp(baseUrl: string): Promise<boolean> {
  const status = await probeServer(baseUrl);
  if (status === 'whiteboard') return true;
  if (status === 'other') {
    throw new CliError(`${baseUrl} is in use by something else; choose another port with WB_PORT`);
  }
  return false;
}

async function discoverRunningServer(dataDir: string): Promise<string | null> {
  const info = await readServerInfo(dataDir);
  if (!info || !isProcessAlive(info.pid)) return null;
  const baseUrl = info.url.replace(/\/+$/, '');
  return (await probeServer(baseUrl)) === 'whiteboard' ? baseUrl : null;
}

async function startServer(
  dataDir: string,
  checkReady: () => Promise<string | null>,
  location = '',
): Promise<string> {
  const logFile = path.join(dataDir, 'server.log');
  const siblingBuiltServer = fileURLToPath(new URL('../server/index.js', import.meta.url));
  const useBuiltServer = MODULE_PATH.endsWith('.js') && existsSync(siblingBuiltServer);
  const args = useBuiltServer
    ? [siblingBuiltServer]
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
  let childExited = false;
  child.once('error', (error) => {
    spawnError = error;
  });
  child.once('exit', (code) => {
    if (code !== null && code !== 0) childExited = true;
  });
  child.unref();
  closeSync(log);

  // If another `wb` started the server at the same moment, one final `checkReady()` after exit finds it.
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && !spawnError) {
    const url = await checkReady();
    if (url) return url;
    if (childExited) break;
    await sleep(POLL_INTERVAL_MS);
  }
  const lateUrl = !spawnError ? await checkReady() : null;
  if (lateUrl) return lateUrl;
  throw new CliError(
    `the server did not start${location}: ${spawnError?.message ?? `see ${logFile}`}`,
  );
}
