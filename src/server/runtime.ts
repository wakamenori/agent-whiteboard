import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo, type Server } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { nanoid } from 'nanoid';

const SERVER_INFO_FILE = 'server.json';
const START_LOCK_FILE = 'server.lock';
const DATA_DIR_LOCK_FILE = 'boards.lock';
const DATA_DIR_EVICT_DIR = 'boards.lock.evict';
const LOCK_POLL_MS = 30;
const STALE_LOCK_MS = 15_000;
const EVICT_DIR_STALE_MS = 5_000;
const DATA_DIR_LOCK_WRITE_GRACE_MS = 2_000;
const LOCK_PROBE_TIMEOUT_MS = 400;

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

async function startLockBeacon(token: string): Promise<{ server: Server; port: number }> {
  const beacon = createServer((socket) => {
    socket.end(`wb-lock:${token}\n`);
  });
  beacon.on('error', () => undefined);
  await new Promise<void>((resolve, reject) => {
    beacon.once('error', reject);
    beacon.listen(0, '127.0.0.1', () => {
      beacon.removeListener('error', reject);
      resolve();
    });
  });
  beacon.unref();
  const { port } = beacon.address() as AddressInfo;
  return { server: beacon, port };
}

function probeLockBeacon(port: number, token: string): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let received = '';
    const finish = (alive: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(alive);
    };
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    socket.setTimeout(LOCK_PROBE_TIMEOUT_MS, () => finish(false));
    socket.on('data', (chunk: string) => {
      received += chunk;
      if (received.includes(`wb-lock:${token}\n`)) finish(true);
    });
    socket.on('end', () => finish(received.trim() === `wb-lock:${token}`));
    socket.on('error', () => finish(false));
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

/**
 * Holds an exclusive lifetime lock on `dataDir` while a server instance is open.
 * Uses a kernel-bound loopback beacon (immune to PID reuse after crashes) and an
 * atomic eviction mutex directory so concurrent starters never race to unlink a fresh lock.
 */
export async function acquireDataDirLock(dataDir: string): Promise<() => Promise<void>> {
  await mkdir(dataDir, { recursive: true });
  const lockFile = dataDirLockPath(dataDir);
  const evictDir = dataDirEvictPath(dataDir);
  const token = nanoid(12);
  const beacon = await startLockBeacon(token);
  const payload: DataDirLockPayload = {
    pid: process.pid,
    token,
    lockPort: beacon.port,
    acquiredAt: Date.now(),
  };

  const closeBeacon = () =>
    new Promise<void>((resolve) => {
      beacon.server.close(() => resolve());
    });

  const makeReleaser = () => {
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await closeBeacon();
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
  };

  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        await writeExclusiveLockFile(lockFile, payload);
        return makeReleaser();
      } catch (error) {
        if (!isErrorCode(error, 'EEXIST')) throw error;
      }

      // Serialize inspection + stale eviction so two processes never unlink a newly replaced lock.
      let holdsEvict = false;
      try {
        await mkdir(evictDir);
        holdsEvict = true;
      } catch (error) {
        if (!isErrorCode(error, 'EEXIST')) throw error;
        const evictStat = await stat(evictDir).catch(() => null);
        if (evictStat && Date.now() - evictStat.mtimeMs > EVICT_DIR_STALE_MS) {
          await rm(evictDir, { recursive: true, force: true });
        }
        await sleep(LOCK_POLL_MS);
        continue;
      }

      try {
        const owner = await inspectDataDirLock(lockFile);
        if (owner.state === 'alive') {
          throw new Error(
            `data directory "${dataDir}" is already locked by running server (pid ${owner.pid})`,
          );
        }
        if (owner.state === 'stale') {
          await rm(lockFile, { force: true });
          await writeExclusiveLockFile(lockFile, payload);
          return makeReleaser();
        }
      } finally {
        if (holdsEvict) {
          await rm(evictDir, { recursive: true, force: true });
        }
      }

      await sleep(LOCK_POLL_MS);
    }
    throw new Error(`could not acquire data directory lock at ${lockFile}`);
  } catch (error) {
    await closeBeacon();
    throw error;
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
    if (typeof parsed.lockPort === 'number' && typeof parsed.token === 'string') {
      const alive = await probeLockBeacon(parsed.lockPort, parsed.token);
      return alive ? { state: 'alive', pid: parsed.pid } : { state: 'stale' };
    }
    // Legacy lock format without `lockPort`: fall back to PID check.
    return isProcessAlive(parsed.pid) ? { state: 'alive', pid: parsed.pid } : { state: 'stale' };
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
