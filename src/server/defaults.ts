export const LOCAL_HOST = '127.0.0.1';
export const DEFAULT_PORT = 43817;
export const DEFAULT_DAEMON_PORT = 47817;
export const DEFAULT_DATA_DIR_NAME = '.agent-whiteboard';

export function localServerUrl(port: number): string {
  return `http://${LOCAL_HOST}:${port}`;
}

export interface PortConfig {
  port: number;
  /** True when the user explicitly set `--port` or `WB_PORT`. */
  explicit: boolean;
}

function parsePortValue(raw: string, min: number): number {
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < min || port > 65535) {
    const range = min > 0 ? ` (expected ${min}..65535)` : '';
    throw new Error(`invalid port "${raw}"${range}`);
  }
  return port;
}

/** `--port`, then `WB_PORT`, then the default. */
export function resolvePortConfig(flag?: string): PortConfig {
  const explicitValue = flag ?? (process.env.WB_PORT || undefined);
  const value = explicitValue ?? String(DEFAULT_PORT);
  return { port: parsePortValue(value, 0), explicit: explicitValue !== undefined };
}

/** `--port`, then `WB_LAUNCHD_PORT`, then the fixed launchd default (1..65535). */
export function resolveDaemonPort(flag?: string): number {
  const raw = flag ?? (process.env.WB_LAUNCHD_PORT || undefined) ?? String(DEFAULT_DAEMON_PORT);
  return parsePortValue(raw, 1);
}

/** Build fingerprint injected at bundle time (or via `WB_BUILD_ID` in tests) to detect stale servers. */
export function resolveBuildId(): string | undefined {
  return process.env.WB_BUILD_ID || undefined;
}
