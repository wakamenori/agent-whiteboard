import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));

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
    outfile: path.join(outDir, 'server/index.js'),
  });

  const cliOutfile = path.join(outDir, 'cli/index.js');
  await esbuild({
    entryPoints: [path.join(ROOT_DIR, 'src/cli/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    banner: { js: '#!/usr/bin/env node' },
    outfile: cliOutfile,
  });
  await chmod(cliOutfile, 0o755);
} finally {
  if (isTempCheck) {
    await rm(outDir, { recursive: true, force: true });
  }
}
