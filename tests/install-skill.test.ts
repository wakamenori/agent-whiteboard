import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { installSkillLinks } from '../scripts/install-skill';

describe('installSkillLinks', () => {
  it('links missing targets, replaces outdated symlinks, keeps matching links, and skips real dirs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wb-skill-install-'));
    try {
      const source = path.join(dir, 'repo', 'skills', 'agent-whiteboard');
      const oldSource = path.join(dir, 'old-dotfiles', 'agent-whiteboard');
      mkdirSync(source, { recursive: true });
      mkdirSync(oldSource, { recursive: true });

      const freshTarget = path.join(dir, 'claude', 'skills', 'agent-whiteboard');
      const outdatedTarget = path.join(dir, 'codex', 'skills', 'agent-whiteboard');
      const realDirTarget = path.join(dir, 'gemini', 'skills', 'agent-whiteboard');

      mkdirSync(path.dirname(outdatedTarget), { recursive: true });
      symlinkSync(oldSource, outdatedTarget);
      mkdirSync(realDirTarget, { recursive: true });

      const first = await installSkillLinks({
        source,
        targets: [freshTarget, outdatedTarget, realDirTarget],
      });
      expect(first).toEqual([
        { target: freshTarget, status: 'linked', source },
        { target: outdatedTarget, status: 'linked', source },
        { target: realDirTarget, status: 'skipped-non-symlink', source },
      ]);
      expect(lstatSync(freshTarget).isSymbolicLink()).toBe(true);
      expect(readlinkSync(freshTarget)).toBe(source);
      expect(readlinkSync(outdatedTarget)).toBe(source);
      expect(lstatSync(realDirTarget).isDirectory()).toBe(true);

      const second = await installSkillLinks({
        source,
        targets: [freshTarget, outdatedTarget],
      });
      expect(second.map((r) => r.status)).toEqual(['unchanged', 'unchanged']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
