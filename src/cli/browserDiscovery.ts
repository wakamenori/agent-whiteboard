import { execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliError } from './errors';

export interface MacSystemBrowser {
  readonly path: string;
  readonly usesGoogleChromePolicy: boolean;
}

export const MAC_SYSTEM_BROWSERS: readonly MacSystemBrowser[] = [
  { path: '/Applications/Chromium.app/Contents/MacOS/Chromium', usesGoogleChromePolicy: false },
  {
    path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    usesGoogleChromePolicy: true,
  },
  {
    path: '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    usesGoogleChromePolicy: true,
  },
  {
    path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    usesGoogleChromePolicy: false,
  },
  {
    path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    usesGoogleChromePolicy: false,
  },
];

export const LINUX_SYSTEM_NAMES = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'brave-browser',
  'microsoft-edge',
] as const;

export const WIN_SYSTEM_RELATIVE_PATHS = [
  'Google/Chrome/Application/chrome.exe',
  'Chromium/Application/chrome.exe',
  'BraveSoftware/Brave-Browser/Application/brave.exe',
  'Microsoft/Edge/Application/msedge.exe',
] as const;

const MANAGED_PREFS_ROOT = '/Library/Managed Preferences';
const CHROME_MANAGED_PLIST = 'com.google.Chrome.plist';
const PLUTIL_TIMEOUT_MS = 2_000;

export interface BrowserDiscoveryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  username?: string;
  managedPrefsRoot?: string;
  macSystemBrowsers?: readonly MacSystemBrowser[];
  isChromeDefaultBrowserPolicyEnabled?: (plistPaths: readonly string[]) => boolean;
}

export function orderMacSystemBrowsers(
  candidates: readonly MacSystemBrowser[],
  demoteGoogleChrome: boolean,
): readonly MacSystemBrowser[] {
  if (!demoteGoogleChrome) return candidates;
  return [
    ...candidates.filter((candidate) => !candidate.usesGoogleChromePolicy),
    ...candidates.filter((candidate) => candidate.usesGoogleChromePolicy),
  ];
}

const HEADLESS_SHELL_LAYOUTS: Partial<Record<string, readonly string[]>> = {
  'darwin:arm64': [
    'chrome-headless-shell-mac-arm64/chrome-headless-shell',
    'chrome-mac/headless_shell',
  ],
  'darwin:x64': [
    'chrome-headless-shell-mac-x64/chrome-headless-shell',
    'chrome-mac/headless_shell',
  ],
  'win32:x64': [
    'chrome-headless-shell-win64/chrome-headless-shell.exe',
    'chrome-win/headless_shell.exe',
  ],
  'win32:ia32': [
    'chrome-headless-shell-win32/chrome-headless-shell.exe',
    'chrome-win/headless_shell.exe',
  ],
  'linux:arm64': [
    'chrome-headless-shell-linux-arm64/chrome-headless-shell',
    'chrome-linux/headless_shell',
  ],
  'linux:x64': [
    'chrome-headless-shell-linux64/chrome-headless-shell',
    'chrome-linux/headless_shell',
  ],
};

const TESTING_CHROME_LAYOUTS: Partial<Record<string, readonly string[]>> = {
  'darwin:arm64': [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  ],
  'darwin:x64': [
    'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  ],
  'win32:x64': ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe'],
  'win32:ia32': ['chrome-win32/chrome.exe', 'chrome-win/chrome.exe'],
  'linux:arm64': ['chrome-linux-arm64/chrome', 'chrome-linux/chrome'],
  'linux:x64': ['chrome-linux64/chrome', 'chrome-linux/chrome'],
};

export function headlessShellRelativePaths(
  platform: NodeJS.Platform,
  arch: string,
): readonly string[] {
  return HEADLESS_SHELL_LAYOUTS[`${platform}:${arch}`] ?? [];
}

export function testingChromeRelativePaths(
  platform: NodeJS.Platform,
  arch: string,
): readonly string[] {
  return TESTING_CHROME_LAYOUTS[`${platform}:${arch}`] ?? [];
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (platform !== 'win32') accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function compareVersionsDesc(a: string, b: string): number {
  const numsA = a.match(/\d+/g)?.map(Number) ?? [];
  const numsB = b.match(/\d+/g)?.map(Number) ?? [];
  const len = Math.max(numsA.length, numsB.length);
  for (let i = 0; i < len; i++) {
    const diff = (numsB[i] ?? 0) - (numsA[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

function listSubdirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareVersionsDesc);
  } catch {
    return [];
  }
}

function findFirstExecutableInSubdirs(
  root: string,
  subdirs: readonly string[],
  relativePaths: readonly string[],
  platform: NodeJS.Platform,
): string | undefined {
  for (const subdir of subdirs) {
    for (const rel of relativePaths) {
      const candidate = path.join(root, subdir, rel);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function resolvePlaywrightCacheDir(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string | undefined {
  const configured = env.PLAYWRIGHT_BROWSERS_PATH;
  // Playwright treats `0` as "use project-local browsers", so do not inspect the shared cache.
  if (configured === '0') return undefined;
  if (configured) return configured;
  if (platform === 'darwin') return path.join(homeDir, 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local'), 'ms-playwright');
  }
  return path.join(env.XDG_CACHE_HOME || path.join(homeDir, '.cache'), 'ms-playwright');
}

function resolvePuppeteerCacheDir(env: NodeJS.ProcessEnv, homeDir: string): string {
  return env.PUPPETEER_CACHE_DIR || path.join(homeDir, '.cache', 'puppeteer');
}

function findDedicatedHeadlessBinary(
  platform: NodeJS.Platform,
  arch: string,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string | undefined {
  const pathShell = findInPath(
    [platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'],
    env,
    platform,
  );
  if (pathShell) return pathShell;

  const playwrightDir = resolvePlaywrightCacheDir(platform, env, homeDir);
  const playwrightEntries = playwrightDir
    ? listSubdirs(playwrightDir).filter((name) =>
        existsSync(path.join(playwrightDir, name, 'INSTALLATION_COMPLETE')),
      )
    : [];
  const puppeteerDir = resolvePuppeteerCacheDir(env, homeDir);
  const shellPaths = headlessShellRelativePaths(platform, arch);
  const testingPaths = testingChromeRelativePaths(platform, arch);

  // Within each tier (headless shell -> Chrome for Testing), check Playwright cache
  // then Puppeteer cache (newest version within each cache wins).
  const puppeteerShellDir = path.join(puppeteerDir, 'chrome-headless-shell');
  const puppeteerChromeDir = path.join(puppeteerDir, 'chrome');
  return (
    (playwrightDir &&
      findFirstExecutableInSubdirs(
        playwrightDir,
        playwrightEntries.filter((name) => name.startsWith('chromium_headless_shell-')),
        shellPaths,
        platform,
      )) ||
    findFirstExecutableInSubdirs(
      puppeteerShellDir,
      listSubdirs(puppeteerShellDir),
      shellPaths,
      platform,
    ) ||
    (playwrightDir &&
      findFirstExecutableInSubdirs(
        playwrightDir,
        playwrightEntries.filter((name) => name.startsWith('chromium-')),
        testingPaths,
        platform,
      )) ||
    findFirstExecutableInSubdirs(
      puppeteerChromeDir,
      listSubdirs(puppeteerChromeDir),
      testingPaths,
      platform,
    )
  );
}

function readDefaultBrowserPolicyWithPlutil(plistPath: string): string | undefined {
  try {
    return execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'DefaultBrowserSettingEnabled', 'raw', '-o', '-', plistPath],
      {
        encoding: 'utf8',
        timeout: PLUTIL_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
  } catch {
    return undefined;
  }
}

export function readMacChromeDefaultBrowserPolicy(
  plistPaths: readonly string[],
  readKey: (plistPath: string) => string | undefined = readDefaultBrowserPolicyWithPlutil,
): boolean {
  for (const plistPath of plistPaths) {
    if (!existsSync(plistPath)) continue;
    if (readKey(plistPath) === 'true') return true;
  }
  return false;
}

function currentUsername(env: NodeJS.ProcessEnv): string | undefined {
  try {
    return os.userInfo().username || env.USER;
  } catch {
    return env.USER;
  }
}

function findMacSystemBrowser(
  candidates: readonly MacSystemBrowser[],
  managedPrefsRoot: string,
  username: string | undefined,
  checkPolicy: (plistPaths: readonly string[]) => boolean,
): string | undefined {
  const plistPaths = [path.join(managedPrefsRoot, CHROME_MANAGED_PLIST)];
  if (username) plistPaths.push(path.join(managedPrefsRoot, username, CHROME_MANAGED_PLIST));

  // When macOS MDM forces DefaultBrowserSettingEnabled=true on com.google.Chrome,
  // Chrome (including Canary) unconditionally requests to become the default browser on
  // startup, triggering an OS modal even under --headless=new --no-default-browser-check.
  // Demote Chrome-policy browsers behind other browsers while keeping them as last resort.
  const ordered = orderMacSystemBrowsers(candidates, checkPolicy(plistPaths));
  return ordered.find((candidate) => isExecutableFile(candidate.path, 'darwin'))?.path;
}

function findWindowsBrowser(env: NodeJS.ProcessEnv): string | undefined {
  const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(
    (value): value is string => Boolean(value),
  );
  for (const root of roots) {
    for (const rel of WIN_SYSTEM_RELATIVE_PATHS) {
      const candidate = path.join(root, rel);
      if (isExecutableFile(candidate, 'win32')) return candidate;
    }
  }
  return undefined;
}

function findSystemBrowser(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  options: BrowserDiscoveryOptions,
): string | undefined {
  if (platform === 'darwin') {
    return findMacSystemBrowser(
      options.macSystemBrowsers ?? MAC_SYSTEM_BROWSERS,
      options.managedPrefsRoot ?? MANAGED_PREFS_ROOT,
      options.username ?? currentUsername(env),
      options.isChromeDefaultBrowserPolicyEnabled ?? readMacChromeDefaultBrowserPolicy,
    );
  }
  if (platform === 'win32') return findWindowsBrowser(env);
  return findInPath(LINUX_SYSTEM_NAMES, env, platform);
}

export function findChromiumBinary(
  explicitPath?: string,
  options: BrowserDiscoveryOptions = {},
): string {
  const env = options.env ?? process.env;
  const requested = explicitPath ?? env.WB_CHROME_PATH;
  if (requested !== undefined) {
    if (!existsSync(requested)) {
      throw new CliError(`Chrome/Chromium executable not found at "${requested}"`);
    }
    return requested;
  }

  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const homeDir = options.homeDir ?? os.homedir();

  // On macOS, prefer standalone headless shells / Chrome for Testing before system
  // browsers to avoid com.google.Chrome MDM policies and LaunchServices UI overhead.
  // On Linux/Windows, keep system browsers first (avoiding Linux AppArmor sandbox
  // issues on cached Playwright binaries) and fall back to caches when absent.
  const found =
    platform === 'darwin'
      ? (findDedicatedHeadlessBinary(platform, arch, env, homeDir) ??
        findSystemBrowser(platform, env, options))
      : (findSystemBrowser(platform, env, options) ??
        findDedicatedHeadlessBinary(platform, arch, env, homeDir));
  if (found) return found;
  throw new CliError(
    'no Chrome/Chromium browser found; install Chrome or pass --chrome-path / WB_CHROME_PATH',
  );
}
