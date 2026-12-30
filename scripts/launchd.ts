import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isProcessAlive, readServerInfo, resolveDataDir } from '../src/server/daemon';
import { HealthResponseSchema, type HealthResponse } from '../src/shared/index';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'dist/server/index.js');
const DEFAULT_LABEL = 'com.agent-whiteboard.server';
const DEFAULT_DAEMON_PORT = 47817;
const WAIT_TIMEOUT_MS = 5000;
const POLL_MS = 100;

interface LaunchdTarget {
  label: string;
  domain: string;
  serviceTarget: string;
  plistPath: string;
  dataDir: string;
}

interface LaunchctlSummary {
  loaded: boolean;
  state: string | null;
  pid: number | null;
}

function usage(): string {
  return `Usage: tsx scripts/launchd.ts <install|restart|status|uninstall> [options]

Commands:
  install     Write ~/Library/LaunchAgents/<label>.plist and start the server
  restart     Restart the installed LaunchAgent (run after "pnpm build")
  status      Print LaunchAgent state, server.json, and /api/health
  uninstall   Stop and remove the LaunchAgent plist

Options:
  --port <n>        Fixed server port (default: ${DEFAULT_DAEMON_PORT}, or WB_LAUNCHD_PORT)
  --data-dir <dir>  Data directory (default: WB_DATA_DIR or ~/.agent-whiteboard)
  --label <name>    LaunchAgent label (default: ${DEFAULT_LABEL})
  --node <path>     Node executable path (default: /opt/homebrew/bin/node or current node)
  -h, --help        Show this help`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function resolveDaemonPort(flag?: string): number {
  const raw = flag ?? process.env.WB_LAUNCHD_PORT ?? String(DEFAULT_DAEMON_PORT);
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error(`invalid port "${raw}" (expected 1..65535)`);
  }
  return port;
}

function resolveNodePath(flag?: string): string {
  if (flag) return path.resolve(flag);
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

function resolveTarget(label: string, dataDirFlag?: string): LaunchdTarget {
  if (typeof process.getuid !== 'function') {
    throw new Error('launchd management requires macOS');
  }
  const domain = `gui/${process.getuid()}`;
  return {
    label,
    domain,
    serviceTarget: `${domain}/${label}`,
    plistPath: path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`),
    dataDir: resolveDataDir(dataDirFlag),
  };
}

function renderPlist(target: LaunchdTarget, nodePath: string, port: number): string {
  const logPath = path.join(target.dataDir, 'launchd.log');
  const programArgs = [nodePath, SERVER_ENTRY, '--port', String(port), '--data-dir', target.dataDir]
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(target.label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(ROOT_DIR)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(os.homedir())}</string>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

function parseLaunchctlSummary(output: string | null): LaunchctlSummary {
  if (!output) return { loaded: false, state: null, pid: null };
  const stateMatch = output.match(/^\tstate = (.+)$/m);
  const pidMatch = output.match(/^\tpid = (\d+)$/m);
  return {
    loaded: true,
    state: stateMatch?.[1] ?? null,
    pid: pidMatch ? Number(pidMatch[1]) : null,
  };
}

function runLaunchctl(args: string[], allowFailure = false): string | null {
  try {
    return execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (allowFailure) return null;
    const stderr =
      error && typeof error === 'object' && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new Error(`launchctl ${args.join(' ')} failed${stderr ? `: ${stderr}` : ''}`, {
      cause: error,
    });
  }
}

async function pollUntil<T>(
  timeoutMs: number,
  check: () => Promise<T | null> | T | null,
  failureMessage: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result !== null) return result;
    await sleep(POLL_MS);
  }
  throw new Error(failureMessage);
}

async function probeHealth(url: string): Promise<HealthResponse | null> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return null;
    const parsed = HealthResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function stopExistingServer(dataDir: string): Promise<void> {
  const info = await readServerInfo(dataDir);
  if (!info || !isProcessAlive(info.pid)) return;
  process.kill(info.pid, 'SIGTERM');
  await pollUntil(
    WAIT_TIMEOUT_MS,
    () => (isProcessAlive(info.pid) ? null : true),
    `existing server PID ${info.pid} did not exit after SIGTERM`,
  );
}

async function install(target: LaunchdTarget, port: number, nodePath: string): Promise<void> {
  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(`built server not found at ${SERVER_ENTRY}; run "pnpm build" first`);
  }

  await mkdir(path.dirname(target.plistPath), { recursive: true });
  await mkdir(target.dataDir, { recursive: true });
  await writeFile(target.plistPath, renderPlist(target, nodePath, port), 'utf8');
  execFileSync('plutil', ['-lint', target.plistPath], { stdio: 'inherit' });

  runLaunchctl(['bootout', target.serviceTarget], true);
  await stopExistingServer(target.dataDir);
  runLaunchctl(['bootstrap', target.domain, target.plistPath]);

  const url = `http://127.0.0.1:${port}`;
  const health = await pollUntil(
    WAIT_TIMEOUT_MS,
    () => probeHealth(url),
    `server did not become healthy at ${url}`,
  );
  const info = await readServerInfo(target.dataDir);
  console.log(
    JSON.stringify({
      action: 'install',
      label: target.label,
      plistPath: target.plistPath,
      url,
      dataDir: target.dataDir,
      pid: info?.pid,
      health,
    }),
  );
}

async function restart(target: LaunchdTarget): Promise<void> {
  const before = await readServerInfo(target.dataDir);
  runLaunchctl(['kickstart', '-k', target.serviceTarget]);

  const { info, health } = await pollUntil(
    WAIT_TIMEOUT_MS,
    async () => {
      const next = await readServerInfo(target.dataDir);
      if (!next || next.pid === before?.pid) return null;
      const nextHealth = await probeHealth(next.url);
      return nextHealth ? { info: next, health: nextHealth } : null;
    },
    `restarted service ${target.label} did not report a healthy server`,
  );

  console.log(
    JSON.stringify({
      action: 'restart',
      label: target.label,
      url: info.url,
      dataDir: target.dataDir,
      previousPid: before?.pid ?? null,
      pid: info.pid,
      health,
    }),
  );
}

async function status(target: LaunchdTarget): Promise<void> {
  const launchd = parseLaunchctlSummary(runLaunchctl(['print', target.serviceTarget], true));
  const serverInfo = await readServerInfo(target.dataDir);
  const health = serverInfo ? await probeHealth(serverInfo.url) : null;
  console.log(
    JSON.stringify({
      label: target.label,
      plistPath: target.plistPath,
      plistExists: existsSync(target.plistPath),
      launchd,
      serverInfo,
      health,
    }),
  );
}

async function uninstall(target: LaunchdTarget): Promise<void> {
  runLaunchctl(['bootout', target.serviceTarget], true);
  await rm(target.plistPath, { force: true });
  console.log(
    JSON.stringify({ action: 'uninstall', label: target.label, plistPath: target.plistPath }),
  );
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('scripts/launchd.ts only supports macOS');
  }

  const { values, positionals } = parseArgs({
    options: {
      port: { type: 'string' },
      'data-dir': { type: 'string' },
      label: { type: 'string' },
      node: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const command = positionals[0];
  if (values.help || !command) {
    console.log(usage());
    return;
  }

  const target = resolveTarget(values.label || DEFAULT_LABEL, values['data-dir']);

  switch (command) {
    case 'install':
      await install(target, resolveDaemonPort(values.port), resolveNodePath(values.node));
      return;
    case 'restart':
      await restart(target);
      return;
    case 'status':
      await status(target);
      return;
    case 'uninstall':
      await uninstall(target);
      return;
    default:
      throw new Error(`unknown command "${command}"\n\n${usage()}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
