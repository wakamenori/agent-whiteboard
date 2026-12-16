import { createWhiteboardServer, DEFAULT_PORT } from './app';
import { removeServerInfoIfOwned, writeServerInfo } from './runtime';
import { resolveDataDir } from './store';

export interface RunServerFlags {
  port?: string;
  'data-dir'?: string;
}

export interface PortConfig {
  port: number;
  /** True when the user explicitly set `--port` or `WB_PORT`. */
  explicit: boolean;
}

/** `--port`, then `WB_PORT`, then the default. */
export function resolvePortConfig(flag?: string): PortConfig {
  const explicitValue = flag ?? (process.env.WB_PORT || undefined);
  const value = explicitValue ?? String(DEFAULT_PORT);
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) throw new Error(`invalid port "${value}"`);
  return { port, explicit: explicitValue !== undefined };
}

/** Runs the server in this process until SIGINT or SIGTERM. */
export async function runServer(flags: RunServerFlags): Promise<void> {
  const dataDir = resolveDataDir(flags['data-dir']);
  const { port: preferredPort, explicit } = resolvePortConfig(flags.port);
  const server = await createWhiteboardServer({
    port: preferredPort,
    allowPortFallback: !explicit,
    dataDir,
  });
  await writeServerInfo(dataDir, { url: server.url, port: server.port, pid: process.pid });
  // The pid is how a user finds and stops a server that the CLI started in the background.
  console.log(JSON.stringify({ url: server.url, dataDir, pid: process.pid }));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void removeServerInfoIfOwned(dataDir, process.pid)
        .catch(() => undefined)
        .then(() => server.close())
        .catch((error: unknown) => {
          console.error(error);
          process.exitCode = 1;
        });
    });
  }
}
