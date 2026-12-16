import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { createWhiteboardServer, type WhiteboardServer } from '../../src/server/app';

/** Removed when the current test finishes. */
export async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-whiteboard-test-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs on a free port with its own data directory, and stops when the current test finishes. */
export async function startTestServer(
  webDistDir?: string,
): Promise<WhiteboardServer & { dataDir: string }> {
  const dataDir = await makeTempDir();
  const server = await createWhiteboardServer({ port: 0, dataDir, webDistDir });
  onTestFinished(() => server.close());
  return { ...server, dataDir };
}
