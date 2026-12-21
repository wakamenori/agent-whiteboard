import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BoardStore } from '../../src/server/store';
import { applyOperations, BoardDocumentSchema, createBoardDocument } from '../../src/shared';
import { makeTempDir, startTestServer } from './helpers';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MIGRATE_SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'migrate-v1-to-v2.mjs');
const MIGRATE_URL = pathToFileURL(MIGRATE_SCRIPT).href;
const T0 = '2026-01-01T00:00:00.000Z';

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

function connectorEditorV1Board(id: string, connectors: Record<string, object>) {
  const board = sampleV1Board(id);
  const line = (lineId: string, fields: object) => ({
    id: lineId,
    type: 'connector',
    startHead: 'none',
    endHead: 'arrow',
    color: 'gray',
    sectionId: null,
    zIndex: 10,
    ...fields,
  });
  return {
    ...board,
    elements: {
      ...board.elements,
      ...Object.fromEntries(
        Object.entries(connectors).map(([lineId, fields]) => [lineId, line(lineId, fields)]),
      ),
    },
  };
}

async function writeBoards(boards: Array<{ id: string }>) {
  const dataDir = await makeTempDir();
  const boardsDir = path.join(dataDir, 'boards');
  await mkdir(boardsDir, { recursive: true });
  for (const board of boards) {
    const file = path.join(boardsDir, `${board.id}.json`);
    await writeFile(file, JSON.stringify(board, null, 2), 'utf8');
  }
  return { dataDir, boardsDir };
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

  it('migrates pinned, detached, bent, and styled connectors, then keeps them as v2', async () => {
    const v1 = connectorEditorV1Board('board_lines', {
      pinned: {
        fromId: 's1',
        toId: 'n1',
        fromAnchor: { side: 'e', offset: 0.25 },
        toAnchor: { side: 'w', offset: 0.5 },
      },
      halfFree: { fromId: 's1', toId: null, fromAnchor: null, toAnchor: { x: 400, y: 120 } },
      free: {
        fromId: null,
        toId: null,
        fromAnchor: { x: -10, y: 5 },
        toAnchor: { x: 90, y: 5 },
        waypoint: { x: 40, y: -30 },
      },
      styled: {
        fromId: 'n1',
        toId: 's1',
        fromAnchor: { side: 'n', offset: 0 },
        toAnchor: { side: 's', offset: 1 },
        waypoint: null,
        lineStyle: 'dotted',
        strokeWidth: 3,
        startHead: 'arrow',
        label: 'back',
      },
      unstyled: { fromId: 's1', toId: 'n1', lineStyle: null, strokeWidth: null },
    });
    const { dataDir, boardsDir } = await writeBoards([v1]);
    const boardPath = path.join(boardsDir, 'board_lines.json');

    const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect({ code: res.code, stderr: res.stderr }).toEqual({ code: 0, stderr: '' });
    const migratedRaw = await readFile(boardPath, 'utf8');
    const migrated = BoardDocumentSchema.parse(JSON.parse(migratedRaw));
    const common = { routing: 'curved', color: 'gray', sectionId: null, zIndex: 10 };
    expect(migrated.elements.pinned).toEqual({
      ...common,
      id: 'pinned',
      type: 'connector',
      start: { kind: 'box', id: 's1', side: 'right', offset: 0.25 },
      end: { kind: 'box', id: 'n1', side: 'left', offset: 0.5 },
      strokeStyle: 'solid',
      strokeWidth: 'thin',
      startHead: 'none',
      endHead: 'arrow',
    });
    expect(migrated.elements.halfFree).toMatchObject({
      start: { kind: 'box', id: 's1' },
      end: { kind: 'point', x: 400, y: 120 },
    });
    expect(migrated.elements.halfFree).not.toHaveProperty('waypoint');
    expect(migrated.elements.free).toMatchObject({
      start: { kind: 'point', x: -10, y: 5 },
      end: { kind: 'point', x: 90, y: 5 },
      waypoint: { x: 40, y: -30 },
    });
    expect(migrated.elements.styled).toEqual({
      ...common,
      id: 'styled',
      type: 'connector',
      start: { kind: 'box', id: 'n1', side: 'top', offset: 0 },
      end: { kind: 'box', id: 's1', side: 'bottom', offset: 1 },
      strokeStyle: 'dotted',
      strokeWidth: 3,
      startHead: 'arrow',
      endHead: 'arrow',
      label: 'back',
    });
    expect(migrated.elements.unstyled).toMatchObject({ strokeStyle: 'solid', strokeWidth: 'thin' });
    expect(migrated.elements.s1).toEqual(v1.elements.s1);
    expect(await new BoardStore(dataDir).get('board_lines')).toEqual(migrated);

    const second = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect({ code: second.code, stderr: second.stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(second.stdout)).toMatchObject({
      migrated: [],
      skippedV2: ['board_lines.json'],
    });
    expect(await readFile(boardPath, 'utf8')).toBe(migratedRaw);
  });

  it('aborts with zero modifications on a contradictory connector end in v1 or v2', async () => {
    const contradictions = [
      connectorEditorV1Board('board_v1', {
        bad: { fromId: 's1', toId: null, toAnchor: { side: 'w', offset: 0.5 } },
      }),
      connectorEditorV1Board('board_v1', {
        bad: { fromId: 's1', toId: 'n1', toAnchor: { x: 1, y: 2 } },
      }),
      connectorEditorV1Board('board_v1', {
        bad: { fromId: 's1', toId: 'n1', toAnchor: { side: 'w', offset: 1.5 } },
      }),
    ];
    for (const board of contradictions) {
      const good = sampleV1Board('board_good');
      const { dataDir, boardsDir } = await writeBoards([good, board]);
      const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
      expect(res.code).toBe(1);
      expect((JSON.parse(res.stderr) as { error: string }).error).toMatch(
        /invalid v1 board file "board_v1\.json"/,
      );
      expect(JSON.parse(await readFile(path.join(boardsDir, 'board_good.json'), 'utf8'))).toEqual(
        good,
      );
      expect(await readdir(dataDir)).not.toContain('backups');
    }

    const v2 = applyOperations(createBoardDocument({ title: 'v2' }, T0, 'board_v2'), [
      { op: 'upsert', element: { type: 'sticky', id: 'a', text: 'a' } },
      {
        op: 'upsert',
        element: {
          type: 'connector',
          id: 'c1',
          start: { kind: 'box', id: 'a' },
          end: { kind: 'box', id: 'a' },
        },
      },
    ]).board;
    const c1 = { ...v2.elements.c1, end: { kind: 'box', id: 'a', offset: 0.5 } };
    const invalidV2 = { ...v2, elements: { ...v2.elements, c1 } };
    expect(BoardDocumentSchema.safeParse(invalidV2).success).toBe(false);
    const { dataDir } = await writeBoards([invalidV2]);
    const res = await runNode([MIGRATE_SCRIPT, '--data-dir', dataDir]);
    expect(res.code).toBe(1);
    expect((JSON.parse(res.stderr) as { error: string }).error).toMatch(
      /invalid v2 board file "board_v2\.json"/,
    );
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
