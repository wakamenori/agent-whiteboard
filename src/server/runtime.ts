import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { nanoid } from 'nanoid';

const SERVER_INFO_FILE = 'server.json';
const START_LOCK_FILE = 'server.lock';
const DATA_DIR_LOCK_FILE = 'boards.lock';
const LOCK_POLL_MS = 50;
const STALE_LOCK_MS = 15_000;
const DATA_DIR_LOCK_WRITE_GRACE_MS = 2_000;

export interface ServerRuntimeInfo {
  url: string;
  port: number;
  pid: number;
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

/**
 * Holds an exclusive lifetime lock on `dataDir` while a server instance is open so two
 * server processes cannot interleave read-modify-write updates against the same board JSON files.
 */
export async function acquireDataDirLock(dataDir: string): Promise<() => Promise<void>> {
  await mkdir(dataDir, { recursive: true });
  const lockFile = dataDirLockPath(dataDir);
  const token = nanoid(10);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const handle = await open(lockFile, 'wx');
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
      } finally {
        await handle.close();
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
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
    } catch (error) {
      if (!isErrorCode(error, 'EEXIST')) throw error;
      const owner = await inspectDataDirLock(lockFile);
      if (owner.state === 'alive') {
        throw new Error(
          `data directory "${dataDir}" is already locked by running server (pid ${owner.pid})`,
        );
      }
      if (owner.state === 'stale') {
        await rm(lockFile, { force: true });
        continue;
      }
      await sleep(LOCK_POLL_MS);
    }
  }
  throw new Error(`could not acquire data directory lock at ${lockFile}`);
}

async function inspectDataDirLock(
  lockFile: string,
): Promise<{ state: 'alive'; pid: number } | { state: 'stale' | 'writing' }> {
  try {
    const [content, fileStat] = await Promise.all([readFile(lockFile, 'utf8'), stat(lockFile)]);
    const pid = parseLockPid(content);
    if (pid !== null) {
      return isProcessAlive(pid) ? { state: 'alive', pid } : { state: 'stale' };
    }
    return Date.now() - fileStat.mtimeMs > DATA_DIR_LOCK_WRITE_GRACE_MS
      ? { state: 'stale' }
      : { state: 'writing' };
  } catch (error) {
    return isErrorCode(error, 'ENOENT') ? { state: 'stale' } : { state: 'writing' };
  }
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
