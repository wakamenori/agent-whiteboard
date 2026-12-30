import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));

/**
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function collectSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  /** @type {string[]} */
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collectSourceFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function computeBuildId() {
  const hash = createHash('sha256');
  for (const rel of ['src/shared', 'src/server', 'src/cli']) {
    for (const file of await collectSourceFiles(path.join(ROOT_DIR, rel))) {
      hash.update(path.relative(ROOT_DIR, file));
      hash.update('\0');
      hash.update(await readFile(file));
      hash.update('\0');
    }
  }
  return hash.digest('hex').slice(0, 12);
}

const { values } = parseArgs({
  options: {
    check: { type: 'boolean', default: false },
    'out-dir': { type: 'string' },
  },
  strict: true,
});

const isTempCheck = Boolean(values.check) && !values['out-dir'];
const cacheRoot = path.join(ROOT_DIR, '.cache');
if (isTempCheck) await mkdir(cacheRoot, { recursive: true });
const outDir = isTempCheck
  ? await mkdtemp(path.join(cacheRoot, 'build-check-'))
  : path.resolve(ROOT_DIR, values['out-dir'] ?? 'dist');
const buildId = await computeBuildId();
const buildDefine = { 'process.env.WB_BUILD_ID': JSON.stringify(buildId) };

try {
  await viteBuild({
    configFile: path.join(ROOT_DIR, 'vite.config.ts'),
    root: ROOT_DIR,
    logLevel: isTempCheck ? 'warn' : 'info',
    build: {
      outDir: path.join(outDir, 'web'),
      emptyOutDir: true,
    },
  });

  await esbuild({
    entryPoints: [path.join(ROOT_DIR, 'src/server/cli-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    define: buildDefine,
    outfile: path.join(outDir, 'server/index.js'),
  });

  const cliOutfile = path.join(outDir, 'cli/index.js');
  await esbuild({
    entryPoints: [path.join(ROOT_DIR, 'src/cli/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    define: buildDefine,
    banner: { js: '#!/usr/bin/env node' },
    outfile: cliOutfile,
  });
  await chmod(cliOutfile, 0o755);
} finally {
  if (isTempCheck) {
    await rm(outDir, { recursive: true, force: true });
  }
}
