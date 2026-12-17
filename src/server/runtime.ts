import { execFile } from 'node:child_process';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createConnection } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { nanoid } from 'nanoid';

const SERVER_INFO_FILE = 'server.json';
const START_LOCK_FILE = 'server.lock';
const DATA_DIR_LOCK_FILE = 'boards.lock';
const DATA_DIR_EVICT_DIR = 'boards.lock.evict';
const LOCK_POLL_MS = 25;
const STALE_LOCK_MS = 15_000;
const EVICT_DIR_STALE_MS = 5_000;
const DATA_DIR_LOCK_WRITE_GRACE_MS = 2_000;
const LOCK_PROBE_TIMEOUT_MS = 400;

const BEACON_WORKER_SCRIPT = `
const { createServer } = require('node:net');
const { parentPort, workerData } = require('node:worker_threads');
const sockets = new Set();
const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => sockets.delete(socket));
  socket.setTimeout(1000, () => socket.destroy());
  socket.end('wb-lock:' + workerData.token + '\\n');
});
server.on('error', (err) => {
  parentPort?.postMessage({ error: String(err) });
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  parentPort?.postMessage({ port: addr && typeof addr === 'object' ? addr.port : 0 });
});
parentPort?.on('message', (msg) => {
  if (msg === 'close') {
    for (const s of sockets) s.destroy();
    server.close(() => process.exit(0));
  }
});
`;

export interface ServerRuntimeInfo {
  url: string;
  port: number;
  pid: number;
}

interface DataDirLockPayload {
  pid: number;
  token: string;
  lockPort: number;
  acquiredAt: number;
}

type ProbeOutcome = 'matched' | 'stale' | 'timeout';

function serverInfoPath(dataDir: string): string {
  return path.join(dataDir, SERVER_INFO_FILE);
}

function startLockPath(dataDir: string): string {
  return path.join(dataDir, START_LOCK_FILE);
}

function dataDirLockPath(dataDir: string): string {
  return path.join(dataDir, DATA_DIR_LOCK_FILE);
}

function dataDirEvictPath(dataDir: string): string {
  return path.join(dataDir, DATA_DIR_EVICT_DIR);
}

async function startLockBeacon(
  token: string,
): Promise<{ close: () => Promise<void>; port: number }> {
  const worker = new Worker(BEACON_WORKER_SCRIPT, {
    eval: true,
    execArgv: [],
    workerData: { token },
  });
  const port = await new Promise<number>((resolve, reject) => {
    const onMessage = (msg: { port?: number; error?: string }) => {
      cleanup();
      if (typeof msg.port === 'number' && msg.port > 0) resolve(msg.port);
      else reject(new Error(msg.error ?? 'failed to bind lock beacon'));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
  });
  worker.unref();

  let closed = false;
  return {
    port,
    close: async () => {
      if (closed) return;
      closed = true;
      await worker.terminate();
    },
  };
}

function probeLockBeacon(port: number, token: string): Promise<ProbeOutcome> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve('stale');
  return new Promise<ProbeOutcome>((resolve) => {
    let settled = false;
    let received = '';
    const finish = (outcome: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(outcome);
    };
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    socket.setTimeout(LOCK_PROBE_TIMEOUT_MS, () => {
      finish(received.length === 0 ? 'timeout' : 'stale');
    });
    socket.on('data', (chunk: string) => {
      received += chunk;
      if (received.includes(`wb-lock:${token}\n`)) finish('matched');
      else if (received.length > 128 || received.includes('\n')) finish('stale');
    });
    socket.on('end', () => finish(received.trim() === `wb-lock:${token}` ? 'matched' : 'stale'));
    socket.on('error', (error) => {
      // A full kernel listen backlog on a SIGSTOPped server yields ECONNRESET with 0 bytes.
      finish(isErrorCode(error, 'ECONNRESET') && received.length === 0 ? 'timeout' : 'stale');
    });
  });
}

function isProcessStopped(pid: number): Promise<boolean> {
  if (process.platform === 'win32') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    execFile('ps', ['-o', 'state=', '-p', String(pid)], { timeout: 500 }, (error, stdout) => {
      if (error) {
        resolve(false);
        return;
      }
      resolve(stdout.trim().startsWith('T'));
    });
  });
}

async function writeExclusiveLockFile(
  lockFile: string,
  payload: DataDirLockPayload,
): Promise<void> {
  const handle = await open(lockFile, 'wx');
  try {
    await handle.writeFile(JSON.stringify(payload));
  } finally {
    await handle.close();
  }
}

async function inspectLockPayload(parsed: Partial<DataDirLockPayload>): Promise<'alive' | 'stale'> {
  if (typeof parsed.pid !== 'number') return 'stale';
  if (typeof parsed.lockPort === 'number' && typeof parsed.token === 'string') {
    const outcome = await probeLockBeacon(parsed.lockPort, parsed.token);
    if (outcome === 'matched') return 'alive';
    if (outcome === 'timeout' && isProcessAlive(parsed.pid)) {
      if (await isProcessStopped(parsed.pid)) {
        return 'alive';
      }
      // Handle SIGCONT arriving right after the first probe timed out.
      if ((await probeLockBeacon(parsed.lockPort, parsed.token)) === 'matched') {
        return 'alive';
      }
    }
    return 'stale';
  }
  return isProcessAlive(parsed.pid) ? 'alive' : 'stale';
}

/**
 * Acquires the `boards.lock.evict` directory mutex by populating a private staging
 * directory with its beacon-backed `.owner` marker FIRST and atomically `rename`-ing
 * it into place. Because the directory is already non-empty at the instant it becomes
 * visible at `evictDir`, a concurrent cleaner's non-recursive `rmdir(evictDir)` fails
 * with `ENOTEMPTY` and can never delete an active mutex.
 */
async function tryAcquireEvictMutex(
  dataDir: string,
  evictDir: string,
  payload: DataDirLockPayload,
): Promise<(() => Promise<void>) | null> {
  const stagingDir = path.join(dataDir, `.${DATA_DIR_EVICT_DIR}.${payload.token}.${nanoid(6)}`);
  const markerName = `${payload.token}.owner`;
  await mkdir(stagingDir, { recursive: true });
  await writeFile(path.join(stagingDir, markerName), JSON.stringify(payload));

  try {
    await rename(stagingDir, evictDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    if (
      isErrorCode(error, 'EEXIST') ||
      isErrorCode(error, 'ENOTEMPTY') ||
      isErrorCode(error, 'EBUSY') ||
      isErrorCode(error, 'EPERM')
    ) {
      return null;
    }
    throw error;
  }

  return async () => {
    await unlink(path.join(evictDir, markerName)).catch(() => undefined);
    await rmdir(evictDir).catch(() => undefined);
  };
}

async function cleanStaleEvictStagingDirs(dataDir: string, now: number): Promise<void> {
  try {
    const dirEntries = await readdir(dataDir);
    for (const name of dirEntries) {
      if (!name.startsWith(`.${DATA_DIR_EVICT_DIR}.`)) continue;
      const stagingPath = path.join(dataDir, name);
      const stagingStat = await stat(stagingPath).catch(() => null);
      if (stagingStat && now - stagingStat.mtimeMs > EVICT_DIR_STALE_MS) {
        await rm(stagingPath, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  } catch {
    // Ignore transient directory listing errors.
  }
}

function parseLockPayloadCandidate(rawContent: string): Partial<DataDirLockPayload> | null {
  try {
    const candidate: unknown = JSON.parse(rawContent);
    return candidate && typeof candidate === 'object'
      ? (candidate as Partial<DataDirLockPayload>)
      : null;
  } catch {
    return null;
  }
}

async function isEvictMarkerActive(
  rawContent: string,
  mtimeMs: number,
  now: number,
): Promise<boolean> {
  const parsedPayload = parseLockPayloadCandidate(rawContent);
  if (parsedPayload && typeof parsedPayload.pid === 'number') {
    return (await inspectLockPayload(parsedPayload)) === 'alive';
  }
  const ownerPid = Number(rawContent.trim());
  const deadOwner = Number.isInteger(ownerPid) && ownerPid > 0 && !isProcessAlive(ownerPid);
  return !deadOwner && now - mtimeMs <= EVICT_DIR_STALE_MS;
}

async function tryCleanStaleEvictDir(dataDir: string, evictDir: string): Promise<void> {
  const now = Date.now();
  await cleanStaleEvictStagingDirs(dataDir, now);

  try {
    const entries = await readdir(evictDir);
    for (const entry of entries) {
      const entryPath = path.join(evictDir, entry);
      const [entryStat, rawContent] = await Promise.all([
        stat(entryPath).catch(() => null),
        readFile(entryPath, 'utf8').catch(() => ''),
      ]);
      if (!entryStat) continue;
      if (await isEvictMarkerActive(rawContent, entryStat.mtimeMs, now)) return;
      await unlink(entryPath).catch(() => undefined);
    }
    const dirStat = await stat(evictDir).catch(() => null);
    if (dirStat && (entries.length > 0 || now - dirStat.mtimeMs > EVICT_DIR_STALE_MS)) {
      await rmdir(evictDir).catch(() => undefined);
    }
  } catch {
    // Already removed.
  }
}

interface DataDirLockAttemptContext {
  dataDir: string;
  lockFile: string;
  evictDir: string;
  token: string;
  beacon: Awaited<ReturnType<typeof startLockBeacon>>;
  removeOwnLockIfPresent: () => Promise<void>;
}

async function claimLockUnderMutex(
  ctx: DataDirLockAttemptContext,
  stillHoldsMutex: () => Promise<boolean>,
): Promise<(() => Promise<void>) | null> {
  if (!(await stillHoldsMutex())) return null;
  await writeExclusiveLockFile(ctx.lockFile, {
    pid: process.pid,
    token: ctx.token,
    lockPort: ctx.beacon.port,
    acquiredAt: Date.now(),
  });
  if (!(await stillHoldsMutex())) {
    await ctx.removeOwnLockIfPresent();
    return null;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      // Remove `boards.lock` while `beacon` is still alive so no concurrent starter can
      // classify our lock as stale and `rm` a successor's lock during shutdown handoff.
      await ctx.removeOwnLockIfPresent();
    } finally {
      await ctx.beacon.close();
    }
  };
}

async function tryAcquireDataDirLockOnce(
  ctx: DataDirLockAttemptContext,
): Promise<(() => Promise<void>) | null> {
  const releaseMutex = await tryAcquireEvictMutex(ctx.dataDir, ctx.evictDir, {
    pid: process.pid,
    token: ctx.token,
    lockPort: ctx.beacon.port,
    acquiredAt: Date.now(),
  });
  if (!releaseMutex) {
    await tryCleanStaleEvictDir(ctx.dataDir, ctx.evictDir);
    return null;
  }

  const stillHoldsMutex = () =>
    stat(path.join(ctx.evictDir, `${ctx.token}.owner`))
      .then(() => true)
      .catch(() => false);

  try {
    const exists = await stat(ctx.lockFile)
      .then(() => true)
      .catch((error: unknown) => {
        if (isErrorCode(error, 'ENOENT')) return false;
        throw error;
      });

    if (!exists) return await claimLockUnderMutex(ctx, stillHoldsMutex);

    const owner = await inspectDataDirLock(ctx.lockFile);
    if (owner.state === 'alive') {
      throw new Error(
        `data directory "${ctx.dataDir}" is already locked by running server (pid ${owner.pid})`,
      );
    }
    if (owner.state === 'stale' && (await stillHoldsMutex())) {
      await rm(ctx.lockFile, { force: true });
      return await claimLockUnderMutex(ctx, stillHoldsMutex);
    }
    return null;
  } finally {
    await releaseMutex();
  }
}

/**
 * Holds an exclusive lifetime lock on `dataDir` while a server instance is open.
 * Every creation and stale eviction of `boards.lock` runs inside the beacon-backed
 * `evictDir` mutex, and release removes `boards.lock` BEFORE closing the worker beacon
 * so restart handoffs and arbitrarily paused (`SIGSTOP`) contenders are linearizable.
 */
export async function acquireDataDirLock(dataDir: string): Promise<() => Promise<void>> {
  await mkdir(dataDir, { recursive: true });
  const lockFile = dataDirLockPath(dataDir);
  const evictDir = dataDirEvictPath(dataDir);
  const token = nanoid(12);
  const beacon = await startLockBeacon(token);
  let ownershipTransferred = false;

  const removeOwnLockIfPresent = async (): Promise<void> => {
    try {
      const raw = await readFile(lockFile, 'utf8');
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (parsed.token === token) {
        await rm(lockFile, { force: true });
      }
    } catch {
      // Lock was already removed.
    }
  };

  const ctx: DataDirLockAttemptContext = {
    dataDir,
    lockFile,
    evictDir,
    token,
    beacon,
    removeOwnLockIfPresent,
  };

  try {
    const deadline = Date.now() + STALE_LOCK_MS;
    for (let attempt = 0; attempt < 600 && Date.now() < deadline; attempt++) {
      const release = await tryAcquireDataDirLockOnce(ctx);
      if (release) {
        ownershipTransferred = true;
        return release;
      }
      await sleep(LOCK_POLL_MS);
    }
    throw new Error(`could not acquire data directory lock at ${lockFile}`);
  } finally {
    if (!ownershipTransferred) {
      await beacon.close();
    }
  }
}

async function inspectDataDirLock(
  lockFile: string,
): Promise<{ state: 'alive'; pid: number } | { state: 'stale' | 'writing' }> {
  let content: string;
  let mtimeMs: number;
  try {
    const [raw, fileStat] = await Promise.all([readFile(lockFile, 'utf8'), stat(lockFile)]);
    content = raw;
    mtimeMs = fileStat.mtimeMs;
  } catch (error) {
    return isErrorCode(error, 'ENOENT') ? { state: 'stale' } : { state: 'writing' };
  }

  let parsed: Partial<DataDirLockPayload> | null = null;
  try {
    parsed = JSON.parse(content) as Partial<DataDirLockPayload>;
  } catch {
    parsed = null;
  }

  if (parsed && typeof parsed.pid === 'number') {
    const state = await inspectLockPayload(parsed);
    return state === 'alive' ? { state: 'alive', pid: parsed.pid } : { state: 'stale' };
  }

  return Date.now() - mtimeMs > DATA_DIR_LOCK_WRITE_GRACE_MS
    ? { state: 'stale' }
    : { state: 'writing' };
}

/** Atomically records the running server for `dataDir` so the CLI can find it on any port. */
export async function writeServerInfo(dataDir: string, info: ServerRuntimeInfo): Promise<void> {
  const file = serverInfoPath(dataDir);
  const tempFile = path.join(dataDir, `.${SERVER_INFO_FILE}.${nanoid(8)}.tmp`);
  await mkdir(dataDir, { recursive: true });
  try {
    await writeFile(tempFile, JSON.stringify(info, null, 2), { flush: true });
    await rename(tempFile, file);
  } catch (error) {
    await rm(tempFile, { force: true });
    throw error;
  }
}

export async function readServerInfo(dataDir: string): Promise<ServerRuntimeInfo | null> {
  let content: string;
  try {
    content = await readFile(serverInfoPath(dataDir), 'utf8');
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(content) as Partial<ServerRuntimeInfo>;
    if (
      typeof parsed.url !== 'string' ||
      typeof parsed.port !== 'number' ||
      typeof parsed.pid !== 'number'
    ) {
      return null;
    }
    return { url: parsed.url, port: parsed.port, pid: parsed.pid };
  } catch {
    return null;
  }
}

/** Removes `server.json` only if it still points to this server process. */
export async function removeServerInfoIfOwned(dataDir: string, pid: number): Promise<void> {
  const current = await readServerInfo(dataDir).catch(() => null);
  if (current?.pid !== pid) return;
  await rm(serverInfoPath(dataDir), { force: true });
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists, just owned by another user.
    return isErrorCode(error, 'EPERM');
  }
}

/**
 * Serializes background server startup per `dataDir` so parallel `wb` commands do
 * not spawn multiple servers on different fallback ports.
 */
export async function withStartLock<T>(
  dataDir: string,
  timeoutMs: number,
  task: () => Promise<T>,
): Promise<T> {
  await mkdir(dataDir, { recursive: true });
  const lockFile = startLockPath(dataDir);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const handle = await open(lockFile, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if (!isErrorCode(error, 'EEXIST')) throw error;
      if (await isStaleLock(lockFile)) {
        await rm(lockFile, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for server start lock at ${lockFile}`);
      }
      await sleep(LOCK_POLL_MS);
    }
  }

  try {
    return await task();
  } finally {
    await rm(lockFile, { force: true });
  }
}

async function isStaleLock(lockFile: string): Promise<boolean> {
  try {
    const [content, fileStat] = await Promise.all([readFile(lockFile, 'utf8'), stat(lockFile)]);
    const pid = parseLockPid(content);
    if (pid !== null && !isProcessAlive(pid)) return true;
    return Date.now() - fileStat.mtimeMs > STALE_LOCK_MS;
  } catch (error) {
    return isErrorCode(error, 'ENOENT');
  }
}

function parseLockPid(content: string): number | null {
  try {
    const parsed = JSON.parse(content) as { pid?: unknown };
    return typeof parsed.pid === 'number' ? parsed.pid : null;
  } catch {
    return null;
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
