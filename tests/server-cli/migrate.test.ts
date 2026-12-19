import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BoardStore } from '../../src/server/store';
import { BoardDocumentSchema } from '../../src/shared';
import { makeTempDir, startTestServer } from './helpers';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIGRATE_SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'migrate-v1-to-v2.mjs');
const MIGRATE_URL = pathToFileURL(MIGRATE_SCRIPT).href;

function sampleV1Board(id: string) {
  return {
    version: 1,
    id,
    title: 'Sample V1 Board',
    project: 'demo',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    revision: 4,
    properties: [{ id: 'effort', name: 'Effort', type: 'number' }],
    labels: [{ id: 'bug', name: 'Bug', color: 'pink' }],
    elements: {
      sec1: {
        id: 'sec1',
        type: 'section',
        title: 'Flow',
        x: 0,
        y: 0,
        width: 500,
        height: 300,
        color: 'blue',
        sectionId: null,
        zIndex: -999999,
      },
      s1: {
        id: 's1',
        type: 'sticky',
        text: '**not bold**\n- not a list\n`literal`',
        x: 24,
        y: 64,
        width: 200,
        height: 140,
        color: 'yellow',
        sectionId: 'sec1',
        zIndex: 1,
        properties: { effort: 2 },
        labelIds: ['bug'],
      },
      n1: {
        id: 'n1',
        type: 'shape',
        shape: 'rounded',
        text: 'Target',
        x: 280,
        y: 64,
        width: 160,
        height: 80,
        color: 'white',
        sectionId: 'sec1',
        zIndex: 2,
      },
      t1: {
        id: 't1',
        type: 'text',
        text: 'Heading',
        fontSize: 'lg',
        x: 24,
        y: 220,
        width: 120,
        height: 36,
        color: 'gray',
        sectionId: 'sec1',
        zIndex: 3,
      },
      c1: {
        id: 'c1',
        type: 'connector',
        fromId: 's1',
        toId: 'n1',
        label: 'flows to',
        startHead: 'none',
        endHead: 'arrow',
        color: 'gray',
        sectionId: 'sec1',
        zIndex: 4,
      },
    },
  };
}

async function runNode(args: string[]) {
  const child = spawn(process.execPath, args, { cwd: PACKAGE_ROOT });
  const [stdout, stderr, code] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    ),
  ]);
  return { stdout, stderr, code };
}

describe('scripts/migrate-v1-to-v2.mjs', () => {
  it('migrates v1 boards atomically, preserves text verbatim, writes backup outside boards/, and is idempotent on v2', async () => {
    const dataDir = await makeTempDir();
    const boardsDir = path.join(dataDir, 'boards');
    await mkdir(boardsDir, { recursive: true });
    const v1 = sampleV1Board('board_alpha');
    const boardPath = path.join(boardsDir, 'board_alpha.json');
    const originalRaw = JSON.stringify(v1, null, 2);
    await writeFile(boardPath, originalRaw, 'utf8');

    // Dry run makes zero modifications and creates no backups.
    const dryRes = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir, '--dry-run']);
    expect({ code: dryRes.code, stderr: dryRes.stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(dryRes.stdout)).toMatchObject({
      dryRun: true,
      backupDir: null,
      migrated: ['board_alpha.json'],
      skippedV2: [],
    });
    expect(await readFile(boardPath, 'utf8')).toBe(originalRaw);

    // Real migration converts v1 -> v2 and backs up outside boards/.
    const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect({ code: res.code, stderr: res.stderr }).toEqual({ code: 0, stderr: '' });
    const output = JSON.parse(res.stdout) as {
      backupDir: string;
      migrated: string[];
      skippedV2: string[];
    };
    expect(output.migrated).toEqual(['board_alpha.json']);
    expect(output.skippedV2).toEqual([]);
    expect(output.backupDir).toBeTruthy();
    expect(output.backupDir.startsWith(boardsDir)).toBe(false);
    expect(await readFile(path.join(output.backupDir, 'board_alpha.json'), 'utf8')).toBe(
      originalRaw,
    );
    expect(await readdir(boardsDir)).toEqual(['board_alpha.json']);

    // Migrated board parses cleanly with BoardDocumentSchema and loads via BoardStore.
    const migrated = BoardDocumentSchema.parse(JSON.parse(await readFile(boardPath, 'utf8')));
    expect(migrated.version).toBe(2);
    expect(migrated.elements.s1).toMatchObject({
      type: 'sticky',
      text: '**not bold**\n- not a list\n`literal`',
    });
    expect(migrated.elements.c1).toMatchObject({
      type: 'connector',
      start: { kind: 'box', id: 's1' },
      end: { kind: 'box', id: 'n1' },
      routing: 'curved',
      strokeStyle: 'solid',
      strokeWidth: 'thin',
      startHead: 'none',
      endHead: 'arrow',
      label: 'flows to',
    });
    expect(migrated.elements.c1).not.toHaveProperty('fromId');
    expect(migrated.elements.c1).not.toHaveProperty('toId');
    expect(await new BoardStore(dataDir).get('board_alpha')).toEqual(migrated);

    // Second run skips already-v2 board with no new backup.
    const second = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect({ code: second.code, stderr: second.stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(second.stdout)).toMatchObject({
      backupDir: null,
      migrated: [],
      skippedV2: ['board_alpha.json'],
    });
  });

  it('aborts with zero modifications if any board file is corrupt or unsupported', async () => {
    const dataDir = await makeTempDir();
    const boardsDir = path.join(dataDir, 'boards');
    await mkdir(boardsDir, { recursive: true });
    const goodRaw = JSON.stringify(sampleV1Board('board_good'), null, 2);
    await writeFile(path.join(boardsDir, 'board_good.json'), goodRaw, 'utf8');
    await writeFile(
      path.join(boardsDir, 'board_bad.json'),
      '{"version": 1, "broken": true',
      'utf8',
    );

    const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect(res.code).toBe(1);
    expect((JSON.parse(res.stderr) as { error: string }).error).toMatch(
      /corrupt board file "board_bad\.json"/,
    );
    expect(await readFile(path.join(boardsDir, 'board_good.json'), 'utf8')).toBe(goodRaw);
    expect(await readdir(dataDir)).not.toContain('backups');
  });

  it('aborts before swap when a source file hash drifts mid-migration', async () => {
    const dataDir = await makeTempDir();
    const boardsDir = path.join(dataDir, 'boards');
    await mkdir(boardsDir, { recursive: true });
    const boardPath = path.join(boardsDir, 'board_drift.json');
    await writeFile(boardPath, JSON.stringify(sampleV1Board('board_drift'), null, 2), 'utf8');

    const script = `
      import { writeFile } from 'node:fs/promises';
      import { migrateBoardsDirectory } from ${JSON.stringify(MIGRATE_URL)};
      try {
        await migrateBoardsDirectory({
          dataDir: ${JSON.stringify(dataDir)},
          onBeforeSwap: async ({ filePath }) => {
            await writeFile(filePath, '{"drifted":true}', 'utf8');
          },
        });
        process.exit(2);
      } catch (err) {
        console.error(err.message);
        process.exit(1);
      }
    `;
    const res = await runNode(['--input-type=module', '-e', script]);
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/changed on disk before swap/);
    expect(await readFile(boardPath, 'utf8')).toBe('{"drifted":true}');
  });

  it('refuses to migrate while a whiteboard server holds the data-dir lock', async () => {
    const { dataDir } = await startTestServer();
    const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect(res.code).toBe(1);
    expect((JSON.parse(res.stderr) as { error: string }).error).toMatch(
      /already locked by running server/,
    );
  });
});
