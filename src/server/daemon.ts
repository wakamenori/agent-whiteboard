import { isProcessAlive, readServerInfo, withStartLock, type ServerRuntimeInfo } from './runtime';
import { resolveDataDir } from './store';

export const DEFAULT_PORT = 43817;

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

export { isProcessAlive, readServerInfo, resolveDataDir, withStartLock, type ServerRuntimeInfo };
