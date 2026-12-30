import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import {
  ApiErrorResponseSchema,
  BOARD_SCHEMA_VERSION,
  HealthResponseSchema,
  SCHEMA_VERSION_HEADER,
  UploadAssetResponseSchema,
  type UploadAssetResponse,
} from '../shared/index';
import {
  isProcessAlive,
  localServerUrl,
  readServerInfo,
  resolveBuildId,
  resolveDataDir,
  resolvePortConfig,
  withStartLock,
} from '../server/daemon';
import { CliError } from './errors';

const MODULE_PATH = fileURLToPath(import.meta.url);
// `src/cli/` and `dist/cli/` are both two levels below the package root.
const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const START_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 100;
const HEALTH_TIMEOUT_MS = 2000;

type ProbeStatus =
  | { kind: 'whiteboard' }
  | { kind: 'incompatible'; schemaVersion?: unknown }
  | { kind: 'stale'; expectedBuildId: string; serverBuildId?: string }
  | { kind: 'other' }
  | { kind: 'down' };

export class ApiClient {
  private constructor(readonly baseUrl: string) {}

  /** Starts a local server first if none is running, unless `WB_SERVER_URL` or `autostart: false` forbids it. */
  static async connect({ autostart }: { autostart: boolean }): Promise<ApiClient> {
    const serverUrl = process.env.WB_SERVER_URL;
    const portConfig = serverUrl ? null : resolvePortConfig();
    const fixedUrl = serverUrl
      ? serverUrl.replace(/\/+$/, '')
      : portConfig?.explicit
        ? localServerUrl(portConfig.port)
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
    const headers: Record<string, string> = {};
    if (method !== 'GET' && method !== 'HEAD') {
      headers[SCHEMA_VERSION_HEADER] = String(BOARD_SCHEMA_VERSION);
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return parseJsonResponse(method, pathname, response, schema);
  }

  async uploadAsset(bytes: Buffer): Promise<UploadAssetResponse> {
    const pathname = '/api/assets';
    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method: 'POST',
      headers: {
        [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
        'content-type': 'application/octet-stream',
      },
      body: new Uint8Array(bytes),
    });
    return parseJsonResponse('POST', pathname, response, UploadAssetResponseSchema);
  }
}

async function parseJsonResponse<S extends z.ZodType>(
  method: string,
  pathname: string,
  response: Response,
  schema: S,
): Promise<z.output<S>> {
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

function describeRequest(method: string, pathname: string): string {
  return `${method} ${pathname}`;
}

function isMismatchedWhiteboardHealth(
  value: unknown,
): value is { ok: true; version: string; focusedBoardId: unknown; schemaVersion?: unknown } {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.ok === true && typeof record.version === 'string' && 'focusedBoardId' in record;
}

function incompatibleServerError(baseUrl: string, found: unknown): CliError {
  const foundLabel =
    typeof found === 'number' || typeof found === 'string' ? String(found) : '1 (legacy)';
  return new CliError(
    `incompatible whiteboard server at ${baseUrl} (expected schemaVersion ${BOARD_SCHEMA_VERSION}, got ${foundLabel}); restart the server with the matching wb version`,
  );
}

function staleServerError(
  baseUrl: string,
  expectedBuildId: string,
  serverBuildId?: string,
): CliError {
  return new CliError(
    `stale whiteboard server at ${baseUrl} (CLI build ${expectedBuildId}, server build ${serverBuildId ?? 'legacy'}); restart the server (e.g. "pnpm daemon:restart") so CLI and server match`,
  );
}

async function probeServer(baseUrl: string): Promise<ProbeStatus> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'down' };
  }
  const health: unknown = await response.json().catch(() => null);
  const parsed = HealthResponseSchema.safeParse(health);
  if (parsed.success) {
    const expectedBuildId = resolveBuildId();
    if (expectedBuildId && parsed.data.buildId !== expectedBuildId) {
      return { kind: 'stale', expectedBuildId, serverBuildId: parsed.data.buildId };
    }
    return { kind: 'whiteboard' };
  }
  if (isMismatchedWhiteboardHealth(health)) {
    return { kind: 'incompatible', schemaVersion: health.schemaVersion };
  }
  return { kind: 'other' };
}

function assertProbeCompatible(baseUrl: string, status: ProbeStatus): void {
  if (status.kind === 'incompatible') {
    throw incompatibleServerError(baseUrl, status.schemaVersion);
  }
  if (status.kind === 'stale') {
    throw staleServerError(baseUrl, status.expectedBuildId, status.serverBuildId);
  }
}

/** Throws if something other than a compatible whiteboard server answers. */
async function isFixedServerUp(baseUrl: string): Promise<boolean> {
  const status = await probeServer(baseUrl);
  if (status.kind === 'whiteboard') return true;
  assertProbeCompatible(baseUrl, status);
  if (status.kind === 'other') {
    throw new CliError(`${baseUrl} is in use by something else; choose another port with WB_PORT`);
  }
  return false;
}

async function discoverRunningServer(dataDir: string): Promise<string | null> {
  const info = await readServerInfo(dataDir);
  if (!info || !isProcessAlive(info.pid)) return null;
  const baseUrl = info.url.replace(/\/+$/, '');
  const status = await probeServer(baseUrl);
  if (status.kind === 'whiteboard') return baseUrl;
  assertProbeCompatible(baseUrl, status);
  return null;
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
