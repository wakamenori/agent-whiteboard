import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseLaunchctlSummary,
  renderPlist,
  resolveTarget,
  runCli,
  type LaunchdRuntime,
} from '../scripts/launchd';
import { DEFAULT_DAEMON_PORT } from '../src/server/daemon';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'wb-launchd-test-'));
  tempDirs.push(dir);
  return dir;
}

function runLaunchd(args: string[], env?: NodeJS.ProcessEnv): { stdout: string; status: number } {
  try {
    const stdout = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/launchd.ts', ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return { stdout, status: 0 };
  } catch (error) {
    const err = error as { status?: number; stderr?: string; stdout?: string };
    return { stdout: String(err.stderr ?? err.stdout ?? ''), status: err.status ?? 1 };
  }
}

/**
 * Use real launchctl on macOS; inject a darwin runtime stub on non-macOS CI
 * so launchd logic is exercised on every platform without skipping tests.
 */
function makeLaunchdRuntime(homeDir: string): LaunchdRuntime {
  return process.platform === 'darwin'
    ? { homeDir }
    : { platform: 'darwin', homeDir, uid: 501, runLaunchctl: () => null };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('launchd script contract', () => {
  it('prints usage with --help or no command', () => {
    const help = runLaunchd(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('install');
    expect(help.stdout).toContain('restart');
    expect(help.stdout).toContain('status');
    expect(help.stdout).toContain('uninstall');

    const empty = runLaunchd([]);
    expect(empty.status).toBe(0);
    expect(empty.stdout).toBe(help.stdout);
  });

  it('rejects unknown commands and out-of-range ports', () => {
    const badCmd = runLaunchd(['bogus']);
    expect(badCmd.status).toBe(1);
    expect(badCmd.stdout).toContain('unknown command "bogus"');

    for (const badPort of ['0', '65536', 'abc']) {
      const result = runLaunchd(['install', '--port', badPort]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`invalid port "${badPort}"`);
    }
  });

  it('rejects daemon actions on non-macOS platforms', async () => {
    for (const args of [
      ['status'],
      ['uninstall'],
      ['install', '--port', String(DEFAULT_DAEMON_PORT)],
      ['restart'],
    ]) {
      await expect(runCli(args, { platform: 'linux' })).rejects.toThrow(
        'scripts/launchd.ts only supports macOS',
      );
    }
  });

  it('renders a plist XML with escaped values', () => {
    const home = '/Users/a&b<"test">';
    const dataDir = "/tmp/wb's&data";
    const target = resolveTarget('com.agent-whiteboard.test<&>', dataDir, {
      homeDir: home,
      uid: 501,
    });

    const xml = renderPlist(target, '/opt/homebrew/bin/node', DEFAULT_DAEMON_PORT, home);
    expect(xml).toContain('<string>com.agent-whiteboard.test&lt;&amp;&gt;</string>');
    expect(xml).toContain('<string>/Users/a&amp;b&lt;&quot;test&quot;&gt;</string>');
    expect(xml).toContain('<string>/tmp/wb&apos;s&amp;data</string>');
    expect(xml).toContain(`<string>${DEFAULT_DAEMON_PORT}</string>`);

    if (process.platform === 'darwin') {
      execFileSync('plutil', ['-lint', '-'], { input: xml, stdio: ['pipe', 'ignore', 'pipe'] });
    }
  });

  it('parses launchctl print output for unloaded and loaded services', () => {
    expect(parseLaunchctlSummary(null)).toEqual({ loaded: false, state: null, pid: null });
    expect(parseLaunchctlSummary('\tstate = running\n\tpid = 4242\n')).toEqual({
      loaded: true,
      state: 'running',
      pid: 4242,
    });
    expect(parseLaunchctlSummary('\tstate = waiting\n')).toEqual({
      loaded: true,
      state: 'waiting',
      pid: null,
    });
  });

  it('reports unloaded status JSON for an isolated label and dataDir', async () => {
    const home = makeTempDir();
    const dataDir = path.join(home, 'data');
    const label = 'com.agent-whiteboard.test-nonexistent';

    const output = await runCli(
      ['status', '--label', label, '--data-dir', dataDir],
      makeLaunchdRuntime(home),
    );

    const parsed = JSON.parse(output) as Record<string, unknown>;
    expect(parsed).toEqual({
      label,
      plistPath: path.join(home, 'Library/LaunchAgents', `${label}.plist`),
      plistExists: false,
      launchd: { loaded: false, state: null, pid: null },
      serverInfo: null,
      health: null,
    });
  });

  it('reads serverInfo from dataDir in status even when daemon is unloaded', async () => {
    const home = makeTempDir();
    const dataDir = makeTempDir();
    const label = 'com.agent-whiteboard.test-nonexistent';
    writeFileSync(
      path.join(dataDir, 'server.json'),
      JSON.stringify({ url: 'http://127.0.0.1:1', port: 1, pid: 999999 }),
    );

    const output = await runCli(
      ['status', '--label', label, '--data-dir', dataDir],
      makeLaunchdRuntime(home),
    );

    const parsed = JSON.parse(output) as Record<string, unknown>;
    expect(parsed.serverInfo).toEqual({ url: 'http://127.0.0.1:1', port: 1, pid: 999999 });
    expect(parsed.health).toBeNull();
  });

  it('removes plist idempotently on uninstall for an isolated label', async () => {
    const home = makeTempDir();
    const label = 'com.agent-whiteboard.test-uninstall';
    const agentsDir = path.join(home, 'Library/LaunchAgents');
    const plistPath = path.join(agentsDir, `${label}.plist`);
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(plistPath, '<plist/>');

    const first = await runCli(['uninstall', '--label', label], makeLaunchdRuntime(home));
    expect(JSON.parse(first)).toEqual({ action: 'uninstall', label, plistPath });
    expect(existsSync(plistPath)).toBe(false);

    const second = await runCli(['uninstall', '--label', label], makeLaunchdRuntime(home));
    expect(JSON.parse(second)).toEqual({ action: 'uninstall', label, plistPath });
  });
});
