import { createWhiteboardServer } from './app';
import { resolveDataDir, resolvePortConfig, type PortConfig } from './daemon';
import { removeServerInfoIfOwned, writeServerInfo } from './runtime';

export type { PortConfig };
export { resolvePortConfig };

export interface RunServerFlags {
  port?: string;
  'data-dir'?: string;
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
