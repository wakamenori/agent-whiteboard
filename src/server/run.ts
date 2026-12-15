import { createWhiteboardServer, DEFAULT_PORT } from './app';
import { resolveDataDir } from './store';

export interface RunServerFlags {
  port?: string;
  'data-dir'?: string;
}

/** `--port`, then `WB_PORT`, then the default. */
export function resolvePort(flag?: string): number {
  const value = flag ?? (process.env.WB_PORT || String(DEFAULT_PORT));
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) throw new Error(`invalid port "${value}"`);
  return port;
}

/** Runs the server in this process until SIGINT or SIGTERM. */
export async function runServer(flags: RunServerFlags): Promise<void> {
  const dataDir = resolveDataDir(flags['data-dir']);
  const { url, close } = await createWhiteboardServer({ port: resolvePort(flags.port), dataDir });
  // The pid is how a user finds and stops a server that the CLI started in the background.
  console.log(JSON.stringify({ url, dataDir, pid: process.pid }));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      close().catch((error: unknown) => {
        console.error(error);
        process.exitCode = 1;
      });
    });
  }
}
