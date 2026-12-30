import { lstat, mkdir, readlink, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
export const SKILL_NAME = 'agent-whiteboard';
export const DEFAULT_SKILL_SOURCE = path.join(ROOT_DIR, 'skills', SKILL_NAME);

export interface SkillLinkResult {
  target: string;
  status: 'linked' | 'unchanged' | 'skipped-non-symlink';
  source: string;
}

export function defaultSkillTargets(home = homedir()): string[] {
  return [
    path.join(home, '.claude', 'skills', SKILL_NAME),
    path.join(home, '.codex', 'skills', SKILL_NAME),
    path.join(home, '.gemini', 'config', 'skills', SKILL_NAME),
  ];
}

export async function installSkillLinks(
  options: { source?: string; targets?: readonly string[] } = {},
): Promise<SkillLinkResult[]> {
  const source = path.resolve(options.source ?? DEFAULT_SKILL_SOURCE);
  const targets = options.targets ?? defaultSkillTargets();
  const results: SkillLinkResult[] = [];

  for (const target of targets) {
    await mkdir(path.dirname(target), { recursive: true });
    let existing: Awaited<ReturnType<typeof lstat>> | null = null;
    try {
      existing = await lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      existing = null;
    }

    if (existing) {
      if (!existing.isSymbolicLink()) {
        results.push({ target, status: 'skipped-non-symlink', source });
        continue;
      }
      const currentLink = await readlink(target);
      const resolvedCurrent = path.resolve(path.dirname(target), currentLink);
      if (resolvedCurrent === source) {
        results.push({ target, status: 'unchanged', source });
        continue;
      }
      await rm(target);
    }

    await symlink(source, target);
    results.push({ target, status: 'linked', source });
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await installSkillLinks();
  console.log(JSON.stringify({ source: DEFAULT_SKILL_SOURCE, results }, null, 2));
  if (results.some((entry) => entry.status === 'skipped-non-symlink')) {
    process.exitCode = 1;
  }
}
