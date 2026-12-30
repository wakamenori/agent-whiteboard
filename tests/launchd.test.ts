import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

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

  it('reports unloaded status JSON for an isolated label and dataDir', () => {
    const home = makeTempDir();
    const dataDir = path.join(home, 'data');
    const label = 'com.agent-whiteboard.test-nonexistent';

    const result = runLaunchd(['status', '--label', label, '--data-dir', dataDir], { HOME: home });
    expect(result.status).toBe(0);

    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed).toEqual({
      label,
      plistPath: path.join(home, 'Library/LaunchAgents', `${label}.plist`),
      plistExists: false,
      launchd: { loaded: false, state: null, pid: null },
      serverInfo: null,
      health: null,
    });
  });

  it('reads serverInfo from dataDir in status even when daemon is unloaded', () => {
    const home = makeTempDir();
    const dataDir = makeTempDir();
    const label = 'com.agent-whiteboard.test-nonexistent';
    writeFileSync(
      path.join(dataDir, 'server.json'),
      JSON.stringify({ url: 'http://127.0.0.1:1', port: 1, pid: 999999 }),
    );

    const result = runLaunchd(['status', '--label', label, '--data-dir', dataDir], { HOME: home });
    expect(result.status).toBe(0);

    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed.serverInfo).toEqual({ url: 'http://127.0.0.1:1', port: 1, pid: 999999 });
    expect(parsed.health).toBeNull();
  });

  it('removes plist idempotently on uninstall for an isolated label', () => {
    const home = makeTempDir();
    const label = 'com.agent-whiteboard.test-uninstall';
    const agentsDir = path.join(home, 'Library/LaunchAgents');
    const plistPath = path.join(agentsDir, `${label}.plist`);
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(plistPath, '<plist/>');

    const first = runLaunchd(['uninstall', '--label', label], { HOME: home });
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({ action: 'uninstall', label, plistPath });
    expect(existsSync(plistPath)).toBe(false);

    const second = runLaunchd(['uninstall', '--label', label], { HOME: home });
    expect(second.status).toBe(0);
    expect(JSON.parse(second.stdout)).toEqual({ action: 'uninstall', label, plistPath });
  });
});
