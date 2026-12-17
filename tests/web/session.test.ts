import { setTimeout as sleep } from 'node:timers/promises';
import fc from 'fast-check';
import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  applyBoardMetaPatch,
  applyOperations,
  BoardDocumentSchema,
  BoardOperationSchema,
  createBoardDocument,
  getBoardRevision,
  isCard,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardOperation,
  type UpdateBoardMetaInput,
} from '../../src/shared';
import { createSession } from '../../src/web/board/session';
import { metadataDiff, restore } from '../../src/web/board/undo';
import { editKey, matchHistoryShortcut } from '../../src/web/ui/editKey';
import { runSeededSteps, stepSeedArb } from '../shared/propertyGenerators';

function normalizeElementsForComparison(
  elements: BoardDocument['elements'],
): Record<string, BoardElement> {
  const normalized: Record<string, BoardElement> = {};
  for (const [id, el] of Object.entries(elements)) {
    if (el.type === 'connector' && el.label === '') {
      const { label: _empty, ...rest } = el;
      normalized[id] = { ...rest, sectionId: el.sectionId ?? null };
    } else {
      normalized[id] = { ...el, sectionId: el.sectionId ?? null };
    }
  }
  return normalized;
}

describe('property undo and redo', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Test' }), [
    { op: 'defineProperty', property: { id: 'size', type: 'number', name: 'Size' } },
    { op: 'defineProperty', property: { id: 'tag', type: 'text', name: 'Tag' } },
    {
      op: 'upsert',
      element: { id: 'a', type: 'sticky', text: 'A', properties: { size: 0, tag: 'old' } },
    },
    { op: 'upsert', element: { id: 'b', type: 'shape', properties: { size: -1.5 } } },
  ]);

  it('restores a deleted definition before its values and can redo the deletion', () => {
    const deleted = applyOperations(board, [{ op: 'deleteProperty', id: 'size' }]).board;
    const undo = BoardOperationSchema.array().parse(restore(deleted, board, deleted));
    const restored = applyOperations(deleted, undo).board;
    expect(restored.elements).toEqual(board.elements);
    const redo = BoardOperationSchema.array().parse(restore(board, deleted, restored));
    expect(applyOperations(restored, redo).board).toMatchObject({
      elements: deleted.elements,
      properties: deleted.properties,
    });
  });

  it('restores a rename and a single cleared value without overwriting a live edit', () => {
    const edited = applyOperations(board, [
      { op: 'defineProperty', property: { id: 'size', type: 'number', name: 'Length' } },
      { op: 'update', id: 'a', patch: { properties: { size: null } } },
    ]).board;
    const live = applyOperations(edited, [
      { op: 'update', id: 'a', patch: { properties: { tag: 'new' } } },
    ]).board;
    const restored = applyOperations(live, restore(edited, board, live)).board;
    expect(restored.properties).toEqual(board.properties);
    expect(restored.elements.a).toMatchObject({ properties: { size: 0, tag: 'new' } });
  });
});

describe('label undo and redo', () => {
  const empty = createBoardDocument({ title: 'Test' });
  const label = { id: 'work', name: 'Work', color: 'green' } as const;
  const defined = applyOperations(empty, [{ op: 'defineLabel', label }]).board;
  const { board } = applyOperations(defined, [
    { op: 'defineLabel', label: { id: 'todo', name: 'To do', color: 'blue' } },
    { op: 'defineLabel', label: { id: 'live', name: 'Live', color: 'yellow' } },
    { op: 'upsert', element: { id: 'a', type: 'sticky', text: 'A', labelIds: ['work'] } },
    { op: 'upsert', element: { id: 'b', type: 'shape', labelIds: ['work'] } },
  ]);

  it('reuses the same id through creation, rename, recolor, undo and redo', () => {
    const undone = applyOperations(defined, restore(defined, empty, defined)).board;
    expect(undone.labels).toEqual([]);
    const redone = applyOperations(undone, restore(empty, defined, undone)).board;
    expect(redone.labels).toEqual([label]);

    const edited = applyOperations(redone, [
      { op: 'defineLabel', label: { ...label, name: 'Done', color: 'pink' } },
    ]).board;
    const restored = applyOperations(edited, restore(edited, defined, edited)).board;
    expect(restored.labels).toEqual([label]);
    expect(applyOperations(restored, restore(defined, edited, restored)).board.labels).toEqual(
      edited.labels,
    );
  });

  it('preserves a concurrent recolor when undoing a rename', () => {
    const renamed = applyOperations(defined, [
      { op: 'defineLabel', label: { ...label, name: 'New' } },
    ]).board;
    const live = applyOperations(renamed, [
      { op: 'defineLabel', label: { ...label, name: 'New', color: 'purple' } },
    ]).board;
    expect(applyOperations(live, restore(renamed, defined, live)).board.labels).toEqual([
      { ...label, color: 'purple' },
    ]);
  });

  it('restores definitions before attachments and deletes them after detachments', () => {
    const deleted = applyOperations(board, [{ op: 'deleteLabel', id: 'work' }]).board;
    const live = applyOperations(deleted, [
      { op: 'update', id: 'a', patch: { addLabelIds: ['live'] } },
    ]).board;
    const undo = BoardOperationSchema.array().parse(restore(deleted, board, live));
    expect(undo[0]).toEqual({ op: 'defineLabel', label });
    const restored = applyOperations(live, undo).board;
    expect(restored.elements.a).toMatchObject({ labelIds: ['live', 'work'] });
    expect(restored.elements.b).toEqual(board.elements.b);
    const redo = BoardOperationSchema.array().parse(restore(board, deleted, restored));
    expect(redo.at(-1)).toEqual({ op: 'deleteLabel', id: 'work' });
    expect(applyOperations(restored, redo).board).toMatchObject({
      elements: live.elements,
      labels: live.labels,
    });
  });

  it('only reverses changed memberships when other labels are added concurrently', () => {
    const edited = applyOperations(board, [
      { op: 'update', id: 'a', patch: { addLabelIds: ['todo'], removeLabelIds: ['work'] } },
    ]).board;
    const live = applyOperations(edited, [
      { op: 'update', id: 'a', patch: { addLabelIds: ['live'] } },
    ]).board;
    const undo = restore(edited, board, live);
    expect(undo).toEqual([
      { op: 'update', id: 'a', patch: { addLabelIds: ['work'], removeLabelIds: ['todo'] } },
    ]);
    const restored = applyOperations(live, undo).board;
    expect(restored.elements.a).toMatchObject({ labelIds: ['live', 'work'] });
    const redone = applyOperations(restored, restore(board, edited, restored)).board;
    expect(redone.elements.a).toMatchObject({ labelIds: ['live', 'todo'] });
  });

  it('skips deleted label ids while restoring other fields and removed cards', () => {
    const edited = applyOperations(board, [
      { op: 'update', id: 'a', patch: { text: 'Edited', removeLabelIds: ['work'] } },
      { op: 'delete', id: 'b' },
    ]).board;
    const live = applyOperations(edited, [{ op: 'deleteLabel', id: 'work' }]).board;
    const restored = applyOperations(live, restore(edited, board, live)).board;
    expect(restored.elements.a).toMatchObject({ text: 'A' });
    expect(restored.elements.a).not.toHaveProperty('labelIds');
    expect(restored.elements.b).not.toHaveProperty('labelIds');
    expect(applyOperations(restored, restore(board, edited, restored)).board.elements).toEqual(
      live.elements,
    );
  });
});

describe('3-way non-destructive concurrent undo (restore & metadataDiff)', () => {
  it('protects subsequent scalar edits by another actor while reverting untouched fields', () => {
    const before = applyOperations(createBoardDocument({ title: 'Board' }), [
      { op: 'upsert', element: { id: 's1', type: 'sticky', text: 'Original', x: 10, y: 20 } },
    ]).board;
    const after = applyOperations(before, [
      { op: 'update', id: 's1', patch: { text: 'User edit', x: 100, y: 200 } },
    ]).board;
    const live = applyOperations(after, [
      { op: 'update', id: 's1', patch: { text: 'Agent refinement' } },
    ]).board;

    const ops = restore(after, before, live);
    const merged = applyOperations(live, ops).board;
    expect(merged.elements.s1).toMatchObject({
      text: 'Agent refinement',
      x: 10,
      y: 20,
    });
  });

  it('does not delete a user-created node if an agent concurrently edited it or attached a connector', () => {
    const before = applyOperations(createBoardDocument({ title: 'Board' }), [
      { op: 'upsert', element: { id: 'anchor', type: 'shape', text: 'Anchor' } },
    ]).board;
    const after = applyOperations(before, [
      { op: 'upsert', element: { id: 'n1', type: 'sticky', text: 'Draft' } },
    ]).board;
    const liveWithConnector = applyOperations(after, [
      { op: 'upsert', element: { id: 'c_agent', type: 'connector', fromId: 'anchor', toId: 'n1' } },
    ]).board;

    const merged = applyOperations(
      liveWithConnector,
      restore(after, before, liveWithConnector),
    ).board;
    expect(merged.elements.n1).toBeDefined();
    expect(merged.elements.c_agent).toBeDefined();
  });

  it('avoids section containment cycles and incompatible same-id type replacements during concurrent edits', () => {
    const before = applyOperations(createBoardDocument({ title: 'Board' }), [
      {
        op: 'upsert',
        element: { id: 'secA', type: 'section', title: 'A', x: 0, y: 0, width: 400, height: 300 },
      },
      {
        op: 'upsert',
        element: {
          id: 'secB',
          type: 'section',
          title: 'B',
          sectionId: 'secA',
          x: 20,
          y: 50,
          width: 200,
          height: 150,
        },
      },
      { op: 'upsert', element: { id: 'item', type: 'sticky', text: 'Card' } },
    ]).board;
    const after = applyOperations(before, [
      { op: 'update', id: 'secB', patch: { sectionId: null } },
      { op: 'update', id: 'item', patch: { text: 'Updated card' } },
    ]).board;
    const live = applyOperations(after, [
      { op: 'update', id: 'secA', patch: { sectionId: 'secB' } },
      { op: 'delete', id: 'item' },
      { op: 'upsert', element: { id: 'item', type: 'text', text: 'Replaced as plain text' } },
    ]).board;

    const ops = BoardOperationSchema.array().parse(restore(after, before, live));
    const merged = applyOperations(live, ops).board;
    expect(BoardDocumentSchema.parse(merged)).toEqual(merged);
    expect(merged.elements.secA?.sectionId).toBe('secB');
    expect(merged.elements.secB?.sectionId).toBeNull();
    expect(merged.elements.item).toMatchObject({ type: 'text', text: 'Replaced as plain text' });
  });

  it('preserves concurrent metadata edits and clears unassigned projects in metadataDiff', () => {
    const beforeAssigned = createBoardDocument({ title: 'Initial', project: 'proj-a' });
    const afterAssigned = applyBoardMetaPatch(beforeAssigned, {
      title: 'User Title',
      project: 'proj-b',
    });
    const liveAssigned = applyBoardMetaPatch(afterAssigned, { title: 'Agent Title' });
    expect(metadataDiff(afterAssigned, beforeAssigned, liveAssigned)).toEqual({
      project: 'proj-a',
    });

    const beforeUnassigned = createBoardDocument({ title: 'Initial' });
    const afterSetProject = applyBoardMetaPatch(beforeUnassigned, {
      title: 'User Title',
      project: 'proj-b',
    });
    const liveConcurrentTitle = applyBoardMetaPatch(afterSetProject, { title: 'Agent Title' });
    expect(metadataDiff(afterSetProject, beforeUnassigned, liveConcurrentTitle)).toEqual({
      project: null,
    });
  });

  it('deletes a newly created node when undoing a batch that also repointed an existing connector to it', () => {
    const before = applyOperations(createBoardDocument({ title: 'Repoint' }), [
      { op: 'upsert', element: { id: 'a', type: 'shape', text: 'A' } },
      { op: 'upsert', element: { id: 'b', type: 'shape', text: 'B' } },
      { op: 'upsert', element: { id: 'c', type: 'connector', fromId: 'a', toId: 'b' } },
    ]).board;
    const after = applyOperations(before, [
      { op: 'upsert', element: { id: 'n1', type: 'sticky', text: 'New target' } },
      { op: 'update', id: 'c', patch: { toId: 'n1' } },
    ]).board;

    const undone = applyOperations(after, restore(after, before, after)).board;
    expect(undone.elements.n1).toBeUndefined();
    expect(undone.elements.c).toMatchObject({ fromId: 'a', toId: 'b' });
  });

  it('restores same-ID type replacements and property type redefinitions in a single batch', () => {
    const before = applyOperations(createBoardDocument({ title: 'TypeChange' }), [
      { op: 'defineProperty', property: { id: 'p1', name: 'Score', type: 'number' } },
      {
        op: 'upsert',
        element: { id: 'e1', type: 'shape', text: 'Box', properties: { p1: 42 } },
      },
      { op: 'upsert', element: { id: 'e2', type: 'sticky', text: 'Peer' } },
      { op: 'upsert', element: { id: 'c1', type: 'connector', fromId: 'e1', toId: 'e2' } },
    ]).board;

    const after = applyOperations(before, [
      { op: 'deleteProperty', id: 'p1' },
      { op: 'defineProperty', property: { id: 'p1', name: 'Notes', type: 'text' } },
      { op: 'delete', id: 'e1' },
      { op: 'upsert', element: { id: 'e1', type: 'text', text: 'Plain text now' } },
      { op: 'update', id: 'e2', patch: { properties: { p1: 'hello' } } },
    ]).board;

    const undoOps = BoardOperationSchema.array().parse(restore(after, before, after));
    const undone = applyOperations(after, undoOps).board;
    expect(undone.properties).toEqual(before.properties);
    expect(normalizeElementsForComparison(undone.elements)).toEqual(
      normalizeElementsForComparison(before.elements),
    );

    const redoOps = BoardOperationSchema.array().parse(restore(before, after, undone));
    const redone = applyOperations(undone, redoOps).board;
    expect(redone.properties).toEqual(after.properties);
    expect(normalizeElementsForComparison(redone.elements)).toEqual(
      normalizeElementsForComparison(after.elements),
    );

    // Swap types of BOTH an endpoint and its connector under the same IDs in one batch
    const swapBefore = applyOperations(createBoardDocument({ title: 'SwapBoth' }), [
      { op: 'upsert', element: { id: 'x', type: 'shape', text: 'Endpoint X' } },
      { op: 'upsert', element: { id: 'y', type: 'sticky', text: 'Endpoint Y' } },
      { op: 'upsert', element: { id: 'z', type: 'sticky', text: 'Endpoint Z' } },
    ]).board;
    const swapAfter = applyOperations(swapBefore, [
      { op: 'delete', id: 'x' },
      { op: 'delete', id: 'y' },
      { op: 'upsert', element: { id: 'y', type: 'shape', text: 'Replaced Y' } },
      { op: 'upsert', element: { id: 'x', type: 'connector', fromId: 'y', toId: 'z' } },
    ]).board;
    const swapUndone = applyOperations(
      swapAfter,
      BoardOperationSchema.array().parse(restore(swapAfter, swapBefore, swapAfter)),
    ).board;
    expect(normalizeElementsForComparison(swapUndone.elements)).toEqual(
      normalizeElementsForComparison(swapBefore.elements),
    );
  });

  it('undoes multi-step text resize, label order, and -0 coordinate chains completely back to empty', () => {
    const b0 = createBoardDocument({ title: 'MultiStep' });
    // Step 1: create sticky at x = -0
    const b1 = applyOperations(b0, [
      { op: 'defineLabel', label: { id: 'l1', name: 'L1', color: 'red' } },
      { op: 'defineLabel', label: { id: 'l2', name: 'L2', color: 'blue' } },
      {
        op: 'upsert',
        element: {
          id: 's1',
          type: 'sticky',
          text: 'Init',
          x: Math.round(-0.3),
          y: 10,
          labelIds: ['l1', 'l2'],
        },
      },
    ]).board;
    // Step 2: long text enlarges height
    const b2 = applyOperations(b1, [
      {
        op: 'update',
        id: 's1',
        patch: {
          text: 'A very long sticky note paragraph that wraps across many lines and grows taller',
        },
      },
    ]).board;
    // Step 3: user drags width narrower while keeping current height, and removes first label
    const s1At2 = b2.elements.s1!;
    const b3 = applyOperations(b2, [
      {
        op: 'update',
        id: 's1',
        patch: {
          width: 90,
          height: 'height' in s1At2 ? s1At2.height : 120,
          removeLabelIds: ['l1'],
        },
      },
    ]).board;
    // Step 4: user shortens text
    const b4 = applyOperations(b3, [{ op: 'update', id: 's1', patch: { text: 'Short' } }]).board;

    // Simulate JSON round-trip turning -0 into 0 on the live board
    let current = JSON.parse(JSON.stringify(b4)) as BoardDocument;
    for (const [after, before] of [
      [b4, b3],
      [b3, b2],
      [b2, b1],
      [b1, b0],
    ] as const) {
      const ops = BoardOperationSchema.array().parse(restore(after, before, current));
      current = JSON.parse(JSON.stringify(applyOperations(current, ops).board)) as BoardDocument;
    }
    expect(current.elements).toEqual({});
    expect(current.labels).toEqual([]);
  });

  it('preserves agent resize, agent section children, and outer-section redo during concurrent edits', () => {
    // 1. Agent resize preserved when undoing text edit
    const t0 = applyOperations(createBoardDocument({ title: 'Resize' }), [
      {
        op: 'upsert',
        element: { id: 'sec', type: 'section', title: 'S', x: 0, y: 0, width: 300, height: 250 },
      },
      {
        op: 'upsert',
        element: {
          id: 'card',
          type: 'sticky',
          text: 'A very long text that would normally estimate over 300px tall at narrow width',
          sectionId: 'sec',
          x: 20,
          y: 50,
          width: 100,
          height: 320,
        },
      },
    ]).board;
    const t1 = applyOperations(t0, [{ op: 'update', id: 'card', patch: { text: 'Short' } }]).board;
    const tLive = applyOperations(t1, [
      { op: 'update', id: 'card', patch: { width: 100, height: 120 } },
      { op: 'update', id: 'sec', patch: { width: 300, height: 250 } },
    ]).board;
    const tMerged = applyOperations(tLive, restore(t1, t0, tLive)).board;
    expect(tMerged.elements.card).toMatchObject({ height: 120 });
    expect(tMerged.elements.sec).toMatchObject({ height: 250 });

    // 2. Agent card placed inside user-created section keeps section alive on undo
    const s0 = createBoardDocument({ title: 'SecKeep' });
    const s1 = applyOperations(s0, [
      { op: 'upsert', element: { id: 'sec1', type: 'section', title: 'User Sec' } },
    ]).board;
    const sLive = applyOperations(s1, [
      {
        op: 'upsert',
        element: { id: 'agentCard', type: 'sticky', text: 'Agent', sectionId: 'sec1' },
      },
    ]).board;
    const sMerged = applyOperations(sLive, restore(s1, s0, sLive)).board;
    expect(sMerged.elements.sec1).toBeDefined();
    expect(sMerged.elements.agentCard?.sectionId).toBe('sec1');

    // 3. Undo card deletion after agent removed inner section places card in outer section, and redo deletes it
    const n0 = applyOperations(createBoardDocument({ title: 'NestedRedo' }), [
      {
        op: 'upsert',
        element: {
          id: 'outer',
          type: 'section',
          title: 'Outer',
          x: 0,
          y: 0,
          width: 500,
          height: 400,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'inner',
          type: 'section',
          title: 'Inner',
          sectionId: 'outer',
          x: 20,
          y: 50,
          width: 300,
          height: 250,
        },
      },
      {
        op: 'upsert',
        element: { id: 'c', type: 'sticky', text: 'Card', sectionId: 'inner', x: 40, y: 100 },
      },
    ]).board;
    const n1 = applyOperations(n0, [{ op: 'delete', id: 'c' }]).board;
    const nLive = applyOperations(n1, [{ op: 'delete', id: 'inner' }]).board;
    const nUndone = applyOperations(nLive, restore(n1, n0, nLive)).board;
    expect(nUndone.elements.c?.sectionId).toBe('outer');
    const nRedone = applyOperations(nUndone, restore(n0, n1, nUndone)).board;
    expect(nRedone.elements.c).toBeUndefined();
  });

  it('round-trips uncontested random batches (including seed -1181431865 and multi-step chains) and preserves concurrent edits under fast-check', () => {
    const property = fc.property(
      fc.array(stepSeedArb, { minLength: 1, maxLength: 12 }),
      fc.array(stepSeedArb, { minLength: 1, maxLength: 8 }),
      fc.array(stepSeedArb, { minLength: 1, maxLength: 8 }),
      (baseSeeds, userSeeds, agentSeeds) => {
        const initial = createBoardDocument(
          { title: 'PropUndo' },
          '2026-01-01T00:00:00.000Z',
          'board_undo_prop',
        );
        const before = runSeededSteps(initial, baseSeeds).board;
        const after = runSeededSteps(before, userSeeds).board;

        // 1. Uncontested Undo -> Redo
        const undoOps = BoardOperationSchema.array().parse(restore(after, before, after));
        const undone = applyOperations(after, undoOps).board;
        expect(BoardDocumentSchema.parse(undone)).toEqual(undone);
        expect(normalizeElementsForComparison(undone.elements)).toEqual(
          normalizeElementsForComparison(before.elements),
        );

        const redoOps = BoardOperationSchema.array().parse(restore(before, after, undone));
        const redone = applyOperations(undone, redoOps).board;
        expect(BoardDocumentSchema.parse(redone)).toEqual(redone);
        expect(normalizeElementsForComparison(redone.elements)).toEqual(
          normalizeElementsForComparison(after.elements),
        );

        // 2. Concurrent 3-way merge: before -> after (user), after -> current (agent)
        const current = runSeededSteps(after, agentSeeds).board;
        const concurrentUndoOps = BoardOperationSchema.array().parse(
          restore(after, before, current),
        );
        const merged = applyOperations(current, concurrentUndoOps).board;
        expect(BoardDocumentSchema.parse(merged)).toEqual(merged);

        const violations: string[] = [];
        for (const [id, currentEl] of Object.entries(current.elements)) {
          if (!Object.hasOwn(after.elements, id) && merged.elements[id]?.type !== currentEl.type) {
            violations.push(`new element ${id} lost or changed type`);
          }
        }

        for (const [id, currentEl] of Object.entries(current.elements)) {
          const afterEl = after.elements[id];
          const mergedEl = merged.elements[id];
          if (
            !afterEl ||
            !mergedEl ||
            afterEl.type !== currentEl.type ||
            mergedEl.type !== currentEl.type
          ) {
            continue;
          }
          if (
            'text' in currentEl &&
            'text' in afterEl &&
            'text' in mergedEl &&
            currentEl.text !== afterEl.text &&
            mergedEl.text !== currentEl.text
          ) {
            violations.push(`text overwritten on ${id}`);
          }
          if (
            currentEl.type === 'section' &&
            afterEl.type === 'section' &&
            mergedEl.type === 'section' &&
            currentEl.title !== afterEl.title &&
            mergedEl.title !== currentEl.title
          ) {
            violations.push(`title overwritten on ${id}`);
          }
          if (isCard(currentEl) && isCard(afterEl) && isCard(mergedEl)) {
            for (const prop of merged.properties ?? []) {
              const curVal = propertyValue(currentEl, prop.id);
              const aftVal = propertyValue(afterEl, prop.id);
              if (
                curVal !== undefined &&
                curVal !== aftVal &&
                propertyValue(mergedEl, prop.id) !== curVal
              ) {
                violations.push(`property ${prop.id} overwritten on ${id}`);
              }
            }
          }
        }
        expect(violations).toEqual([]);
      },
    );

    fc.assert(property, { seed: -1181431865, numRuns: 25 });
    fc.assert(property, { numRuns: 400 });

    // 3. Multi-step single-user undo stack unwinding back to empty board
    fc.assert(
      fc.property(fc.array(stepSeedArb, { minLength: 1, maxLength: 20 }), (seeds) => {
        const b0 = createBoardDocument(
          { title: 'StackUnwind' },
          '2026-01-01T00:00:00.000Z',
          'board_stack',
        );
        const history: Array<{ before: BoardDocument; after: BoardDocument }> = [];
        let live = b0;
        for (const seed of seeds) {
          const step = runSeededSteps(live, [seed]);
          if (step.appliedOps.length === 0) continue;
          history.push({ before: live, after: step.board });
          live = JSON.parse(JSON.stringify(step.board)) as BoardDocument;
        }
        for (let i = history.length - 1; i >= 0; i--) {
          const entry = history[i]!;
          const ops = BoardOperationSchema.array().parse(restore(entry.after, entry.before, live));
          live = JSON.parse(JSON.stringify(applyOperations(live, ops).board)) as BoardDocument;
        }
        expect(live.elements).toEqual({});
        expect(live.properties ?? []).toEqual([]);
        expect(live.labels ?? []).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});

describe('createSession and editKey Solid 2.0 runtime behavior', () => {
  function installBrowserEnv(
    handler: (input: string, init?: RequestInit) => Promise<Response>,
    onWsSend?: (
      socket: { onmessage: ((event: { data: string }) => void) | null },
      data: string,
    ) => void,
  ) {
    const origFetch = globalThis.fetch;
    const origWebSocket = globalThis.WebSocket;
    const sockets: StubSocket[] = [];

    class StubSocket {
      static readonly OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() {
        sockets.push(this);
      }
      send(data: string) {
        onWsSend?.(this, data);
      }
      close() {}
    }

    const windowTarget = new EventTarget();
    Object.assign(globalThis, {
      location: { protocol: 'http:', host: '127.0.0.1:43817' },
      window: Object.assign(windowTarget, {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      }),
      WebSocket: StubSocket,
      fetch: async (input: string | URL | Request, init?: RequestInit) =>
        handler(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          init,
        ),
    });
    onTestFinished(() => {
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWebSocket;
      Reflect.deleteProperty(globalThis, 'location');
      Reflect.deleteProperty(globalThis, 'window');
    });
    return { sockets };
  }

  function readMutationHeader(init?: RequestInit): string | undefined {
    if (!init?.headers || Array.isArray(init.headers) || init.headers instanceof Headers) {
      return undefined;
    }
    return init.headers['X-WB-Mutation-Id'];
  }

  it('flushes selection and optimistic commits synchronously without shadowing drainPending or duplicating requests', async () => {
    let serverBoard: BoardDocument = createBoardDocument({ title: 'Live Session' });
    let postCount = 0;

    installBrowserEnv(async (_url, init) => {
      if (init?.method === 'POST') {
        postCount++;
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const body = JSON.parse(rawBody) as { operations: BoardOperation[] };
        const applied = applyOperations(serverBoard, body.operations);
        serverBoard = applied.board;
        return new Response(JSON.stringify(applied), { status: 200 });
      }
      return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession(serverBoard.id);
    });
    onTestFinished(() => dispose());
    flush();

    for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
    expect(session.board()?.title).toBe('Live Session');

    const ok = session.commit([
      { op: 'upsert', element: { id: 's1', type: 'sticky', text: 'First' } },
    ]);
    expect(ok).toBe(true);
    expect(session.board()?.elements.s1).toMatchObject({ id: 's1', text: 'First' });

    session.select(['s1']);
    expect(session.selection()).toEqual(['s1']);

    for (let i = 0; i < 50 && postCount < 1; i++) await sleep(10);
    await sleep(20);
    expect(postCount).toBe(1);

    session.travel();
    expect(session.board()?.elements.s1).toBeUndefined();
    for (let i = 0; i < 50 && postCount < 2; i++) await sleep(10);
    expect(postCount).toBe(2);
  });

  it('handles future clock skew AND external cloud-sync replacements that lower or omit revision without losing subsequent user edits', async () => {
    let serverBoard: BoardDocument = {
      ...createBoardDocument({ title: 'Clock Skewed' }),
      updatedAt: '2099-01-01T00:00:00.000Z',
      revision: 6,
    };

    const { sockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        serverBoard = applyBoardMetaPatch(serverBoard, patch, '2026-12-17T00:00:00.000Z');
        return new Response(JSON.stringify({ board: serverBoard }), { status: 200 });
      }
      if (init?.method === 'POST') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const body = JSON.parse(rawBody) as { operations: BoardOperation[] };
        const applied = applyOperations(serverBoard, body.operations, '2026-12-17T00:00:00.000Z');
        serverBoard = applied.board;
        return new Response(JSON.stringify(applied), { status: 200 });
      }
      return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), { status: 200 });
    });

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession(serverBoard.id);
    });
    onTestFinished(() => dispose());
    flush();

    for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
    expect(getBoardRevision(session.board()!)).toBe(6);

    // 1. Normal 2026 edit succeeds even though previous updatedAt was 2099 (revision 6 -> 7)
    session.rename('Fixed Despite 2099 Clock', '');
    for (let i = 0; i < 50 && getBoardRevision(serverBoard) < 7; i++) await sleep(10);
    await sleep(20);
    expect(session.board()?.title).toBe('Fixed Despite 2099 Clock');
    expect(getBoardRevision(session.board()!)).toBe(7);

    // 2. External iCloud Drive sync arrives at revision 3 (lower revision!) -> must display immediately
    const syncedLowerRev: BoardDocument = {
      ...serverBoard,
      title: 'Synced From Another Device',
      updatedAt: '2026-12-17T00:05:00.000Z',
      revision: 3,
    };
    serverBoard = syncedLowerRev;
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: syncedLowerRev }),
    });
    flush();
    expect(session.board()?.title).toBe('Synced From Another Device');
    expect(getBoardRevision(session.board()!)).toBe(3);

    // 3. Next 3 user edits (revisions 4, 5, 6, all < old revision 7) must all appear and stay visible
    for (const step of ['Edit 1', 'Edit 2', 'Edit 3']) {
      session.commit([{ op: 'upsert', element: { id: 's1', type: 'sticky', text: step } }]);
      await sleep(20);
      expect(session.board()?.elements.s1).toMatchObject({ text: step });
    }
    expect(getBoardRevision(session.board()!)).toBe(6);

    // 4. Legacy tool strips `revision` entirely while offline, then socket reconnects
    const { revision: _stripped, ...legacyBoard } = serverBoard;
    serverBoard = { ...legacyBoard, title: 'Legacy Tool Sync' };
    sockets[0]?.onopen?.();
    await sleep(25);
    expect(session.board()?.title).toBe('Legacy Tool Sync');
    expect(session.board()?.revision).toBeUndefined();
  });

  it('rejects malformed HTTP API responses via Zod schema validation instead of trusting raw JSON', async () => {
    installBrowserEnv(
      async () => new Response(JSON.stringify({ board: { invalid: true } }), { status: 200 }),
    );

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession('board_bad');
    });
    onTestFinished(() => dispose());
    flush();

    for (let i = 0; i < 50 && !session.error(); i++) await sleep(10);
    expect(session.board()).toBeUndefined();
    expect(session.error()).not.toBe('');
  });

  it('flushes cancellation before blur on Escape in editKey so blur handlers do not save cancelled drafts', () => {
    const saved: string[] = [];
    let dispose!: () => void;
    let readDraft!: () => string | undefined;
    let writeDraft!: (value: string | undefined) => void;

    createRoot((d) => {
      dispose = d;
      const [draft, setDraft] = createSignal<string | undefined>('Typed before escape');
      readDraft = draft;
      writeDraft = setDraft;
    });
    onTestFinished(() => dispose());
    flush();

    const fakeInput = {
      blur() {
        const current = readDraft();
        if (current !== undefined) saved.push(current);
      },
    };
    let prevented = false;
    editKey(
      {
        key: 'Escape',
        keyCode: 27,
        shiftKey: false,
        isComposing: false,
        currentTarget: fakeInput,
        preventDefault() {
          prevented = true;
        },
      },
      () => writeDraft(undefined),
    );
    expect(prevented).toBe(true);
    expect(readDraft()).toBeUndefined();
    expect(saved).toEqual([]);
  });

  it('suppresses Board Cmd/Ctrl+Z when Canvas prevents default during an active pointer drag gesture', () => {
    const baseEvent = {
      isComposing: false,
      altKey: false,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      key: 'z',
      target: null,
    };
    expect(matchHistoryShortcut({ ...baseEvent, defaultPrevented: false })).toEqual({
      redo: false,
    });
    expect(matchHistoryShortcut({ ...baseEvent, shiftKey: true, defaultPrevented: false })).toEqual(
      {
        redo: true,
      },
    );
    // When Canvas capture-phase listener sees an active gesture(), it calls event.preventDefault(),
    // causing Board's bubble-phase listener to ignore Cmd/Ctrl+Z mid-drag.
    expect(matchHistoryShortcut({ ...baseEvent, defaultPrevented: true })).toBeNull();
  });

  it('undoes and redoes setting and clearing project metadata on an unassigned board end-to-end', async () => {
    let serverBoard = createBoardDocument({ title: 'Unassigned Board' });
    const patches: UpdateBoardMetaInput[] = [];

    installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        patches.push(patch);
        serverBoard = applyBoardMetaPatch(serverBoard, patch);
        return new Response(JSON.stringify({ board: serverBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), { status: 200 });
    });

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession(serverBoard.id);
    });
    onTestFinished(() => dispose());
    flush();

    for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
    expect(session.board()?.project).toBeUndefined();

    // 1. Assign project on unassigned board -> Undo must send { project: null } -> Redo restores 'alpha'
    session.rename('Unassigned Board', 'alpha');
    expect(session.board()?.project).toBe('alpha');
    session.travel(false);
    expect(session.board()?.project).toBeUndefined();
    session.travel(true);
    expect(session.board()?.project).toBe('alpha');

    // 2. Clear project back to unassigned -> Undo restores 'alpha' -> Redo sends { project: null }
    session.rename('Unassigned Board', '');
    expect(session.board()?.project).toBeUndefined();
    session.travel(false);
    expect(session.board()?.project).toBe('alpha');
    session.travel(true);
    expect(session.board()?.project).toBeUndefined();

    for (let i = 0; i < 50 && patches.length < 6; i++) await sleep(10);
    expect(patches).toEqual([
      { project: 'alpha' },
      { project: null },
      { project: 'alpha' },
      { project: null },
      { project: 'alpha' },
      { project: null },
    ]);
    expect(serverBoard.project).toBeUndefined();
  });

  it('preserves a concurrent project update when undoing an entire chain while earlier title writes are pending', async () => {
    for (const timing of ['before-undo', 'after-undo-queued'] as const) {
      let serverBoard = createBoardDocument({ title: 'Initial' });
      const patches: UpdateBoardMetaInput[] = [];
      let pausedFirstTitlePatch = false;
      let unblockTitlePatch: (() => void) | undefined;

      const { sockets } = installBrowserEnv(async (_url, init) => {
        if (init?.method === 'PATCH') {
          const rawBody = typeof init.body === 'string' ? init.body : '{}';
          const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
          if (patch.title === 'T1' && !pausedFirstTitlePatch) {
            pausedFirstTitlePatch = true;
            await new Promise<void>((resolve) => {
              unblockTitlePatch = resolve;
            });
          }
          patches.push(patch);
          serverBoard = applyBoardMetaPatch(serverBoard, patch);
          return new Response(JSON.stringify({ board: serverBoard }), { status: 200 });
        }
        return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), {
          status: 200,
        });
      });

      let dispose!: () => void;
      const session = createRoot((d) => {
        dispose = d;
        return createSession(serverBoard.id);
      });
      onTestFinished(() => dispose());
      flush();

      for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);

      // 1. User assigns project 'a' and lets that first PATCH settle on server
      session.rename('Initial', 'a');
      for (let i = 0; i < 50 && serverBoard.project !== 'a'; i++) await sleep(10);
      await sleep(10);

      // 2. User queues title edits T1 (held in flight) and T2
      session.rename('T1', 'a');
      for (let i = 0; i < 50 && !unblockTitlePatch; i++) await sleep(5);
      session.rename('T2', 'a');

      const applyConcurrentAgentProjectB = () => {
        serverBoard = applyBoardMetaPatch(serverBoard, { project: 'b' });
        sockets[0]?.onmessage?.({
          data: JSON.stringify({ type: 'board:updated', board: serverBoard }),
        });
        flush();
      };

      if (timing === 'before-undo') {
        applyConcurrentAgentProjectB();
      }

      // 3. Undo T2 -> T1 -> project 'a' while T1 is still pending
      session.travel(false);
      session.travel(false);
      session.travel(false);

      if (timing === 'after-undo-queued') {
        applyConcurrentAgentProjectB();
      }

      unblockTitlePatch?.();
      for (let i = 0; i < 80 && session.board()?.title !== 'Initial'; i++) await sleep(10);
      await sleep(20);

      expect(serverBoard.title).toBe('Initial');
      expect(serverBoard.project).toBe('b');
      expect(session.board()?.project).toBe('b');
      expect(patches).not.toContainEqual({ project: null });
      dispose();
    }
  });

  it('restores remote project b (never stale project a) when assigning project c and undoing while title writes are pending', async () => {
    for (const timing of ['before-c', 'between-c-and-undo', 'after-undo-queued'] as const) {
      let serverBoard = createBoardDocument({ title: 'Initial', project: 'a' });
      let pausedFirstTitlePatch = false;
      let unblockTitlePatch: (() => void) | undefined;

      const { sockets } = installBrowserEnv(async (_url, init) => {
        if (init?.method === 'PATCH') {
          const rawBody = typeof init.body === 'string' ? init.body : '{}';
          const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
          if (patch.title === 'T1' && !pausedFirstTitlePatch) {
            pausedFirstTitlePatch = true;
            await new Promise<void>((resolve) => {
              unblockTitlePatch = resolve;
            });
          }
          serverBoard = applyBoardMetaPatch(serverBoard, patch);
          return new Response(JSON.stringify({ board: serverBoard }), { status: 200 });
        }
        return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), {
          status: 200,
        });
      });

      let dispose!: () => void;
      const session = createRoot((d) => {
        dispose = d;
        return createSession(serverBoard.id);
      });
      onTestFinished(() => dispose());
      flush();

      for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
      expect(session.board()?.project).toBe('a');

      // 1. Hold title write 'T1' in flight
      session.rename('T1', 'a');
      for (let i = 0; i < 50 && !unblockTitlePatch; i++) await sleep(5);

      const deliverRemoteProjectB = () => {
        serverBoard = applyBoardMetaPatch(serverBoard, { project: 'b' });
        sockets[0]?.onmessage?.({
          data: JSON.stringify({ type: 'board:updated', board: serverBoard }),
        });
        flush();
      };

      if (timing === 'before-c') {
        deliverRemoteProjectB();
      }
      expect(session.board()).toMatchObject({
        title: 'T1',
        project: timing === 'before-c' ? 'b' : 'a',
      });

      // 2. Assign project 'c' while 'T1' is still pending
      session.rename('T1', 'c');
      expect(session.board()?.project).toBe('c');

      if (timing === 'between-c-and-undo') {
        deliverRemoteProjectB();
      }

      // 3. Undo project 'c' ( either while pending or after unblocking )
      let optimisticBeforeDrain: string | undefined;
      if (timing === 'after-undo-queued') {
        session.travel(false);
        deliverRemoteProjectB();
        optimisticBeforeDrain = session.board()?.project;
        unblockTitlePatch?.();
      } else if (timing === 'between-c-and-undo') {
        session.travel(false);
        optimisticBeforeDrain = session.board()?.project;
        unblockTitlePatch?.();
      } else {
        unblockTitlePatch?.();
        for (let i = 0; i < 50 && serverBoard.project !== 'c'; i++) await sleep(10);
        await sleep(10);
        session.travel(false);
        optimisticBeforeDrain = session.board()?.project;
      }
      expect(optimisticBeforeDrain).toBe('b');

      for (let i = 0; i < 80 && serverBoard.project !== 'b'; i++) await sleep(10);
      await sleep(20);

      expect(serverBoard).toMatchObject({ title: 'T1', project: 'b' });
      expect(session.board()).toMatchObject({ title: 'T1', project: 'b' });
      dispose();
    }
  });

  it('restores remote project b even when WS delivery is delayed by 220ms, an earlier write fails, or lower-revision cloud-sync reuses revision numbers', async () => {
    // Case A: T1 HTTP response arrives BEFORE WS broadcast for remote b, and WS broadcasts are
    // delayed by 220ms (> any short client timer) while PATCH responses include `previousBoard`.
    for (const undoMode of ['queued', 'subsequent-before-ws'] as const) {
      let serverBoard = createBoardDocument({ title: 'Initial', project: 'a' });
      let delayedFrames: BoardDocument[] = [];
      let unblockT1: (() => void) | undefined;

      const { sockets } = installBrowserEnv(async (_url, init) => {
        if (init?.method === 'PATCH') {
          const rawBody = typeof init.body === 'string' ? init.body : '{}';
          const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
          if (patch.title === 'T1') {
            await new Promise<void>((resolve) => {
              unblockT1 = resolve;
            });
            const prevT1 = serverBoard;
            serverBoard = applyBoardMetaPatch(serverBoard, patch);
            const t1Response = serverBoard;
            // Remote 'b' executes on server right after T1; its WS frame is delayed by 220ms!
            serverBoard = applyBoardMetaPatch(serverBoard, { project: 'b' });
            delayedFrames.push(serverBoard);
            return new Response(JSON.stringify({ board: t1Response, previousBoard: prevT1 }), {
              status: 200,
            });
          }
          const previousBoard = serverBoard;
          serverBoard = applyBoardMetaPatch(serverBoard, patch);
          const resp = serverBoard;
          delayedFrames.push(resp);
          if (patch.project === 'c') {
            const toDeliver = [...delayedFrames];
            delayedFrames = [];
            setTimeout(() => {
              for (const frame of toDeliver) {
                sockets[0]?.onmessage?.({
                  data: JSON.stringify({ type: 'board:updated', board: frame }),
                });
              }
              flush();
            }, 220);
          }
          return new Response(JSON.stringify({ board: resp, previousBoard }), { status: 200 });
        }
        return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), {
          status: 200,
        });
      });

      let dispose!: () => void;
      const session = createRoot((d) => {
        dispose = d;
        return createSession(serverBoard.id);
      });
      onTestFinished(() => dispose());
      flush();

      for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
      sockets[0]?.onopen?.();
      await sleep(10);

      session.rename('T1', 'a');
      for (let i = 0; i < 50 && !unblockT1; i++) await sleep(5);
      session.rename('T1', 'c');
      if (undoMode === 'queued') {
        session.travel(false);
      }
      unblockT1?.();

      if (undoMode === 'subsequent-before-ws') {
        // Trigger Undo BEFORE the 220ms delayed WebSocket frames arrive!
        for (let i = 0; i < 50 && serverBoard.project !== 'c'; i++) await sleep(5);
        await sleep(15);
        session.travel(false);
      }

      for (let i = 0; i < 80 && serverBoard.project !== 'b'; i++) await sleep(10);
      // Wait past the 220ms delayed WS delivery to confirm late WS frames do not overwrite 'b' with 'c'
      await sleep(260);

      expect(serverBoard).toMatchObject({ title: 'T1', project: 'b' });
      expect(session.board()).toMatchObject({ title: 'T1', project: 'b' });
      dispose();
    }

    // Case B: An earlier queued write fails (500), followed by queued project 'c' and its queued Undo
    let serverBoard = createBoardDocument({ title: 'Initial', project: 'b' });
    let unblockFailingOp: (() => void) | undefined;

    installBrowserEnv(async (_url, init) => {
      if (init?.method === 'POST') {
        await new Promise<void>((resolve) => {
          unblockFailingOp = resolve;
        });
        return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
      }
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const previousBoard = serverBoard;
        serverBoard = applyBoardMetaPatch(serverBoard, patch);
        return new Response(JSON.stringify({ board: serverBoard, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), { status: 200 });
    });

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession(serverBoard.id);
    });
    onTestFinished(() => dispose());
    flush();

    for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);

    session.commit([{ op: 'upsert', element: { id: 's1', type: 'sticky', text: 'Will fail' } }]);
    for (let i = 0; i < 50 && !unblockFailingOp; i++) await sleep(5);

    session.rename('Initial', 'c');
    session.travel(false);
    unblockFailingOp?.();

    for (let i = 0; i < 80 && !session.error(); i++) await sleep(10);
    await sleep(30);

    expect(serverBoard.project).toBe('b');
    expect(session.board()?.project).toBe('b');
    dispose();

    // Case C: Lower-revision cloud-sync reset reuses revision numbers without corrupting older Undo entries
    let resetBoard: BoardDocument = {
      ...createBoardDocument({ title: 'T0', project: 'a' }),
      revision: 3,
    };
    const { sockets: resetSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const previousBoard = resetBoard;
        resetBoard = applyBoardMetaPatch(resetBoard, patch);
        return new Response(JSON.stringify({ board: resetBoard, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: resetBoard, selectedIds: [] }), { status: 200 });
    });

    let disposeReset!: () => void;
    const resetSession = createRoot((d) => {
      disposeReset = d;
      return createSession(resetBoard.id);
    });
    onTestFinished(() => disposeReset());
    flush();

    for (let i = 0; i < 50 && !resetSession.board(); i++) await sleep(10);

    // Older title-only edit at revision 3 -> 4 (project remains 'a')
    resetSession.rename('T1', 'a');
    for (let i = 0; i < 50 && resetBoard.title !== 'T1'; i++) await sleep(10);
    await sleep(10);

    // Lower-revision cloud-sync reset back down to revision 2 (project 'a'), then remote/local edits reuse rev 3 ('c')!
    resetBoard = { ...resetBoard, title: 'T1', project: 'a', revision: 2 };
    resetSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: resetBoard }),
    });
    flush();

    // Project change 'a' -> 'c' now produces revision 3 (reusing revision 3, which was predecessor of older rev 4!)
    resetSession.rename('T1', 'c');
    for (let i = 0; i < 50 && resetBoard.project !== 'c'; i++) await sleep(10);
    resetSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: resetBoard }),
    });
    flush();

    // Undo project change ('c' -> 'a'), then Undo older title-only change ('T1' -> 'T0'): project MUST stay 'a', never 'c'!
    resetSession.travel(false);
    resetSession.travel(false);
    for (let i = 0; i < 50 && resetBoard.title !== 'T0'; i++) await sleep(10);
    await sleep(20);

    expect(resetBoard).toMatchObject({ title: 'T0', project: 'a' });
    expect(resetSession.board()).toMatchObject({ title: 'T0', project: 'a' });
    disposeReset();

    // Case D: Submit 'c' from 'a', receive remote 'b' while 'c' is in flight, Undo ('b' shown),
    // then receive 'c' WS echo BEFORE 'c' HTTP response and immediately save 'a' -> must persist 'a'!
    let echoBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let resolvePatchC: (() => void) | undefined;
    let cMutationId: string | undefined;
    let cResponseDoc: BoardDocument | undefined;
    let cPreviousDoc: BoardDocument | undefined;

    const { sockets: echoSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          cMutationId = readMutationHeader(init);
          await new Promise<void>((resolve) => {
            resolvePatchC = resolve;
          });
          return new Response(
            JSON.stringify({ board: cResponseDoc, previousBoard: cPreviousDoc }),
            { status: 200 },
          );
        }
        const previousBoard = echoBoard;
        echoBoard = applyBoardMetaPatch(echoBoard, patch);
        return new Response(JSON.stringify({ board: echoBoard, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: echoBoard, selectedIds: [] }), { status: 200 });
    });

    let disposeEcho!: () => void;
    const echoSession = createRoot((d) => {
      disposeEcho = d;
      return createSession(echoBoard.id);
    });
    onTestFinished(() => disposeEcho());
    flush();

    for (let i = 0; i < 50 && !echoSession.board(); i++) await sleep(10);

    // 1. Submit 'c' (held in flight before reaching server) and receive untagged watcher 'c' then 'b'
    echoSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !resolvePatchC; i++) await sleep(5);

    // Untagged file-watcher update with identical 'c' must NOT latch head.echoed, so subsequent 'b' rebases!
    echoBoard = applyBoardMetaPatch(echoBoard, { project: 'c' });
    echoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: echoBoard }),
    });
    flush();

    echoBoard = applyBoardMetaPatch(echoBoard, { project: 'b' });
    echoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: echoBoard }),
    });
    flush();

    // 2. Undo while 'c' is still in flight -> displays 'b'
    echoSession.travel(false);
    expect(echoSession.board()?.project).toBe('b');

    // 3. Server processes 'c' on top of 'b' and delivers tagged WS echo of 'c' BEFORE 'c' HTTP response!
    cPreviousDoc = echoBoard;
    echoBoard = applyBoardMetaPatch(echoBoard, { project: 'c' });
    cResponseDoc = echoBoard;
    echoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: echoBoard, mutationId: cMutationId }),
    });
    flush();

    // Optimistic projection must STILL show 'b' (not revert to stale 'a'), so saving 'a' sends { project: 'a' }!
    expect(echoSession.board()?.project).toBe('b');
    echoSession.rename('Initial', 'a');
    expect(echoSession.board()?.project).toBe('a');

    resolvePatchC?.();
    for (let i = 0; i < 80 && echoBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(echoBoard.project).toBe('a');
    expect(echoSession.board()?.project).toBe('a');
    disposeEcho();

    // Case E: Start at 'a', submit 'c', receive 'c' WS echo while HTTP remains pending,
    // Undo ('a' shown), receive an unrelated remote sticky creation, then save 'c' before HTTP completes!
    let stickyBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let resolveFirstC: (() => void) | undefined;
    let firstCMutationId: string | undefined;
    let firstCResponse: BoardDocument | undefined;
    let firstCPrevious: BoardDocument | undefined;
    let heldFirstC = false;

    const { sockets: stickySockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c' && !heldFirstC) {
          heldFirstC = true;
          firstCMutationId = readMutationHeader(init);
          firstCPrevious = stickyBoard;
          stickyBoard = applyBoardMetaPatch(stickyBoard, patch);
          firstCResponse = stickyBoard;
          await new Promise<void>((resolve) => {
            resolveFirstC = resolve;
          });
          return new Response(
            JSON.stringify({ board: firstCResponse, previousBoard: firstCPrevious }),
            { status: 200 },
          );
        }
        const previousBoard = stickyBoard;
        stickyBoard = applyBoardMetaPatch(stickyBoard, patch);
        return new Response(JSON.stringify({ board: stickyBoard, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: stickyBoard, selectedIds: [] }), { status: 200 });
    });

    let disposeSticky!: () => void;
    const stickySession = createRoot((d) => {
      disposeSticky = d;
      return createSession(stickyBoard.id);
    });
    onTestFinished(() => disposeSticky());
    flush();

    for (let i = 0; i < 50 && !stickySession.board(); i++) await sleep(10);

    // 1. Submit 'c' and deliver its tagged WS echo while HTTP response remains pending
    stickySession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !resolveFirstC; i++) await sleep(5);
    stickySockets[0]?.onmessage?.({
      data: JSON.stringify({
        type: 'board:updated',
        board: stickyBoard,
        mutationId: firstCMutationId,
      }),
    });
    flush();

    // 2. Undo -> shows 'a'
    stickySession.travel(false);
    expect(stickySession.board()?.project).toBe('a');

    // 3. Receive unrelated remote sticky creation while HTTP for first 'c' is STILL pending
    stickyBoard = applyOperations(stickyBoard, [
      { op: 'upsert', element: { id: 'remote_s1', type: 'sticky', text: 'Remote note' } },
    ]).board;
    stickySockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: stickyBoard }),
    });
    flush();

    // Projection must stay 'a' (plus remote_s1), so saving 'c' queues { project: 'c' } and persists 'c'!
    expect(stickySession.board()?.project).toBe('a');
    expect(stickySession.board()?.elements.remote_s1).toBeDefined();
    stickySession.rename('Initial', 'c');
    expect(stickySession.board()?.project).toBe('c');

    resolveFirstC?.();
    for (let i = 0; i < 80 && stickyBoard.project !== 'c'; i++) await sleep(10);
    await sleep(20);

    expect(stickyBoard.project).toBe('c');
    expect(stickySession.board()?.project).toBe('c');
    disposeSticky();

    // Case F: Save 'c' then Undo to 'a' (with both WS frames delayed), submit 'c' again,
    // receive stale earlier 'c' + 'a' WS frames then live remote 'b', Undo, receive new 'c' echo, and save 'a'!
    let staleEchoBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    const delayedWsQueue: Array<{ board: BoardDocument; mutationId?: string }> = [];
    let cPatchCount = 0;
    let resolveSecondC: (() => void) | undefined;
    let secondCMutationId: string | undefined;
    let secondCResponse: BoardDocument | undefined;
    let secondCPrevious: BoardDocument | undefined;

    const { sockets: staleSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        if (patch.project === 'c') {
          cPatchCount++;
          if (cPatchCount === 2) {
            secondCMutationId = mutId;
            await new Promise<void>((resolve) => {
              resolveSecondC = resolve;
            });
            return new Response(
              JSON.stringify({ board: secondCResponse, previousBoard: secondCPrevious }),
              { status: 200 },
            );
          }
        }
        const previousBoard = staleEchoBoard;
        staleEchoBoard = applyBoardMetaPatch(staleEchoBoard, patch);
        delayedWsQueue.push({ board: staleEchoBoard, mutationId: mutId });
        return new Response(JSON.stringify({ board: staleEchoBoard, previousBoard }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ board: staleEchoBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeStale!: () => void;
    const staleSession = createRoot((d) => {
      disposeStale = d;
      return createSession(staleEchoBoard.id);
    });
    onTestFinished(() => disposeStale());
    flush();

    for (let i = 0; i < 50 && !staleSession.board(); i++) await sleep(10);

    // 1. Save 'c' (rev 2) then Undo to 'a' (rev 3) over HTTP while both WS frames sit in delayedWsQueue
    staleSession.rename('Initial', 'c');
    staleSession.travel(false);
    for (let i = 0; i < 50 && delayedWsQueue.length < 2; i++) await sleep(10);
    await sleep(10);
    expect(staleEchoBoard.project).toBe('a');

    // 2. Submit 'c' again (held in flight), then deliver delayed earlier 'c' (rev 2), 'a' (rev 3), and remote 'b' (rev 4)
    staleSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !resolveSecondC; i++) await sleep(5);

    staleEchoBoard = applyBoardMetaPatch(staleEchoBoard, { project: 'b' });
    delayedWsQueue.push({ board: staleEchoBoard });
    for (const frame of delayedWsQueue) {
      staleSockets[0]?.onmessage?.({
        data: JSON.stringify({ type: 'board:updated', ...frame }),
      });
    }
    flush();

    // 3. Undo second 'c', deliver new 'c' WS echo (rev 5) before its HTTP response, and explicitly save 'a'
    staleSession.travel(false);
    expect(staleSession.board()?.project).toBe('b');

    secondCPrevious = staleEchoBoard;
    staleEchoBoard = applyBoardMetaPatch(staleEchoBoard, { project: 'c' });
    secondCResponse = staleEchoBoard;
    staleSockets[0]?.onmessage?.({
      data: JSON.stringify({
        type: 'board:updated',
        board: staleEchoBoard,
        mutationId: secondCMutationId,
      }),
    });
    flush();

    // Projection must display 'b' (never premature 'a' latched from stale rev 2 'c'), so saving 'a' persists 'a'!
    expect(staleSession.board()?.project).toBe('b');
    staleSession.rename('Initial', 'a');
    expect(staleSession.board()?.project).toBe('a');

    resolveSecondC?.();
    for (let i = 0; i < 80 && staleEchoBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(staleEchoBoard.project).toBe('a');
    expect(staleSession.board()?.project).toBe('a');
    disposeStale();

    // Case G: Local 'c' echoes on WS while its HTTP completion is pending, THEN remote 'b' arrives
    // before HTTP completion, then Undo and explicit save of 'a' (with title change) -> must persist 'a'!
    let postEchoBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let resolvePostEchoC: (() => void) | undefined;
    let postEchoCMutId: string | undefined;
    let postEchoCResp: BoardDocument | undefined;
    let postEchoCPrev: BoardDocument | undefined;

    const { sockets: postEchoSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          postEchoCMutId = readMutationHeader(init);
          postEchoCPrev = postEchoBoard;
          postEchoBoard = applyBoardMetaPatch(postEchoBoard, patch);
          postEchoCResp = postEchoBoard;
          await new Promise<void>((resolve) => {
            resolvePostEchoC = resolve;
          });
          return new Response(
            JSON.stringify({ board: postEchoCResp, previousBoard: postEchoCPrev }),
            { status: 200 },
          );
        }
        const previousBoard = postEchoBoard;
        postEchoBoard = applyBoardMetaPatch(postEchoBoard, patch);
        return new Response(JSON.stringify({ board: postEchoBoard, previousBoard }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ board: postEchoBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposePostEcho!: () => void;
    const postEchoSession = createRoot((d) => {
      disposePostEcho = d;
      return createSession(postEchoBoard.id);
    });
    onTestFinished(() => disposePostEcho());
    flush();

    for (let i = 0; i < 50 && !postEchoSession.board(); i++) await sleep(10);

    // 1. Local 'c' echoes on WS while HTTP completion remains pending
    postEchoSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !resolvePostEchoC; i++) await sleep(5);
    postEchoSockets[0]?.onmessage?.({
      data: JSON.stringify({
        type: 'board:updated',
        board: postEchoBoard,
        mutationId: postEchoCMutId,
      }),
    });
    flush();

    // 2. Remote 'b' arrives AFTER local 'c' echoed, BEFORE 'c' HTTP completion!
    postEchoBoard = applyBoardMetaPatch(postEchoBoard, { project: 'b' });
    postEchoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: postEchoBoard }),
    });
    flush();
    expect(postEchoSession.board()?.project).toBe('b');

    // 3. Undo (must preserve 'b', not replay echoed 'c' or revert to 'a') and save ('Updated', 'a')!
    postEchoSession.travel(false);
    expect(postEchoSession.board()?.project).toBe('b');
    postEchoSession.rename('Updated', 'a');
    expect(postEchoSession.board()).toMatchObject({ title: 'Updated', project: 'a' });

    resolvePostEchoC?.();
    for (let i = 0; i < 80 && postEchoBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(postEchoBoard).toMatchObject({ title: 'Updated', project: 'a' });
    expect(postEchoSession.board()).toMatchObject({ title: 'Updated', project: 'a' });
    disposePostEcho();

    // Case H: External lower-revision cloud-sync reset ('b' at rev 2 from rev 6 'a') arrives while 'c'
    // is in flight, user clicks Undo ('b'), 'c' echoes at rev 3 before HTTP completion, and user saves 'a'!
    let inflightResetBoard: BoardDocument = {
      ...createBoardDocument({ title: 'Initial', project: 'a' }),
      revision: 6,
    };
    let resolveInflightResetC: (() => void) | undefined;
    let inflightResetCMutId: string | undefined;
    let inflightResetCResp: BoardDocument | undefined;
    let inflightResetCPrev: BoardDocument | undefined;

    const { sockets: inflightResetSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          inflightResetCMutId = readMutationHeader(init);
          await new Promise<void>((resolve) => {
            resolveInflightResetC = resolve;
          });
          return new Response(
            JSON.stringify({ board: inflightResetCResp, previousBoard: inflightResetCPrev }),
            { status: 200 },
          );
        }
        const previousBoard = inflightResetBoard;
        inflightResetBoard = applyBoardMetaPatch(inflightResetBoard, patch);
        return new Response(JSON.stringify({ board: inflightResetBoard, previousBoard }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ board: inflightResetBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeInflightReset!: () => void;
    const inflightResetSession = createRoot((d) => {
      disposeInflightReset = d;
      return createSession(inflightResetBoard.id);
    });
    onTestFinished(() => disposeInflightReset());
    flush();

    for (let i = 0; i < 50 && !inflightResetSession.board(); i++) await sleep(10);

    inflightResetSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !resolveInflightResetC; i++) await sleep(5);

    // Lower-revision external reset to rev 2 ('b') arrives while 'c' is in flight!
    inflightResetBoard = {
      ...inflightResetBoard,
      project: 'b',
      revision: 2,
    };
    inflightResetSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: inflightResetBoard }),
    });
    flush();

    inflightResetSession.travel(false);
    expect(inflightResetSession.board()?.project).toBe('b');

    // Server executes 'c' on top of rev 2 ('b') -> rev 3 ('c') and echoes on WS before HTTP completes!
    inflightResetCPrev = inflightResetBoard;
    inflightResetBoard = applyBoardMetaPatch(inflightResetBoard, { project: 'c' });
    inflightResetCResp = inflightResetBoard;
    inflightResetSockets[0]?.onmessage?.({
      data: JSON.stringify({
        type: 'board:updated',
        board: inflightResetBoard,
        mutationId: inflightResetCMutId,
      }),
    });
    flush();

    expect(inflightResetSession.board()?.project).toBe('b');
    inflightResetSession.rename('Initial', 'a');
    expect(inflightResetSession.board()?.project).toBe('a');

    resolveInflightResetC?.();
    for (let i = 0; i < 80 && inflightResetBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(inflightResetBoard.project).toBe('a');
    expect(inflightResetSession.board()?.project).toBe('a');
    disposeInflightReset();
  });

  it('reconciles WebSocket reconnect refresh GET-first and stale pre-reset HTTP completions without losing explicit saves', async () => {
    // Case I: WebSocket disconnects while 'c' PATCH is held before server execution, board changes to
    // project 'b' (tested at BOTH lower revision 2 and higher revision 7), socket reconnects and refresh GET
    // completes, Undo displays 'b', 'c' executes and delivers tagged WS echo while HTTP response is held,
    // and user explicitly saves ('Updated', 'a') or ('Initial', 'a') -> MUST persist 'a' (never 'b')!
    for (const remoteRev of [2, 7] as const) {
      for (const nextTitle of ['Updated', 'Initial'] as const) {
        let reconnBoard: BoardDocument = {
          ...createBoardDocument({ title: 'Initial', project: 'a' }),
          revision: 6,
        };
        const appliedOnServer = new Map<
          string,
          { previousBoard: BoardDocument; board: BoardDocument }
        >();
        let releasePatchToServer: (() => void) | undefined;
        let releasePatchResponse: (() => void) | undefined;
        let reconnCMutId: string | undefined;

        const { sockets: reconnSockets } = installBrowserEnv(async (_url, init) => {
          if (init?.method === 'PATCH') {
            const rawBody = typeof init.body === 'string' ? init.body : '{}';
            const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
            const mutId = readMutationHeader(init);
            if (patch.project === 'c') {
              reconnCMutId = mutId;
              await new Promise<void>((resolve) => {
                releasePatchToServer = resolve;
              });
              const previousBoard = reconnBoard;
              reconnBoard = applyBoardMetaPatch(reconnBoard, patch);
              const executedBoard = reconnBoard;
              if (mutId) appliedOnServer.set(mutId, { previousBoard, board: executedBoard });
              reconnSockets.at(-1)?.onmessage?.({
                data: JSON.stringify({
                  type: 'board:updated',
                  board: executedBoard,
                  mutationId: mutId,
                }),
              });
              flush();
              await new Promise<void>((resolve) => {
                releasePatchResponse = resolve;
              });
              return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
                status: 200,
              });
            }
            const previousBoard = reconnBoard;
            reconnBoard = applyBoardMetaPatch(reconnBoard, patch);
            if (mutId) appliedOnServer.set(mutId, { previousBoard, board: reconnBoard });
            return new Response(JSON.stringify({ board: reconnBoard, previousBoard }), {
              status: 200,
            });
          }
          const pendingHeader =
            init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)
              ? init.headers['X-WB-Pending-Mutation-Id']
              : undefined;
          const match = pendingHeader ? appliedOnServer.get(pendingHeader) : undefined;
          return new Response(
            JSON.stringify({
              board: reconnBoard,
              selectedIds: [],
              ...(match && pendingHeader
                ? { appliedMutation: { mutationId: pendingHeader, ...match } }
                : {}),
            }),
            { status: 200 },
          );
        });

        let disposeReconn!: () => void;
        const reconnSession = createRoot((d) => {
          disposeReconn = d;
          return createSession(reconnBoard.id);
        });
        onTestFinished(() => disposeReconn());
        flush();

        for (let i = 0; i < 50 && !reconnSession.board(); i++) await sleep(10);
        reconnSockets[0]?.onopen?.();
        await sleep(10);

        // 1. Submit 'c', holding PATCH before server execution
        reconnSession.rename('Initial', 'c');
        for (let i = 0; i < 50 && !releasePatchToServer; i++) await sleep(5);

        // 2. Disconnect WebSocket, replace board with project 'b' at rev 2 or rev 7, then reconnect!
        reconnSockets[0]?.onclose?.();
        reconnBoard = {
          ...reconnBoard,
          project: 'b',
          revision: remoteRev,
        };
        // Wait for reconnect timer (500ms) or trigger new socket open immediately once created
        for (let i = 0; i < 80 && reconnSockets.length < 2; i++) await sleep(10);
        reconnSockets[1]?.onopen?.();
        await sleep(25);

        // 3. Undo displays 'b'
        reconnSession.travel(false);
        expect(reconnSession.board()?.project).toBe('b');

        // 4. Release 'c' PATCH to execute on server and deliver tagged WS echo while holding HTTP response
        releasePatchToServer?.();
        for (let i = 0; i < 50 && !releasePatchResponse; i++) await sleep(5);

        // Projection after echo + pending Undo must STILL be 'b' (never stale 'a')!
        expect(reconnCMutId).toBeDefined();
        expect(reconnSession.board()?.project).toBe('b');

        // 5. Submit BoardForm with (nextTitle, 'a'), then release HTTP response
        reconnSession.rename(nextTitle, 'a');
        expect(reconnSession.board()).toMatchObject({ title: nextTitle, project: 'a' });

        releasePatchResponse?.();
        for (let i = 0; i < 80 && reconnBoard.project !== 'a'; i++) await sleep(10);
        await sleep(20);

        expect(reconnBoard).toMatchObject({ title: nextTitle, project: 'a' });
        expect(reconnSession.board()).toMatchObject({ title: nextTitle, project: 'a' });
        disposeReconn();
      }
    }

    // Case J: 'c' executes on server while WS disconnects (holding 'c' HTTP response), external reset
    // replaces board with 'b' at revision 2, WS reconnects & refresh GET completes with appliedMutation,
    // and then 'c' stale HTTP response arrives -> must NOT overwrite 'b' with stale 'c'!
    let staleHttpBoard: BoardDocument = {
      ...createBoardDocument({ title: 'Initial', project: 'a' }),
      revision: 6,
    };
    const staleApplied = new Map<string, { previousBoard: BoardDocument; board: BoardDocument }>();
    let releaseStaleHttp: (() => void) | undefined;

    const { sockets: staleHttpSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        const previousBoard = staleHttpBoard;
        staleHttpBoard = applyBoardMetaPatch(staleHttpBoard, patch);
        const executedBoard = staleHttpBoard;
        if (mutId) staleApplied.set(mutId, { previousBoard, board: executedBoard });
        await new Promise<void>((resolve) => {
          releaseStaleHttp = resolve;
        });
        return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
          status: 200,
        });
      }
      const pendingHeader =
        init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)
          ? init.headers['X-WB-Pending-Mutation-Id']
          : undefined;
      const match = pendingHeader ? staleApplied.get(pendingHeader) : undefined;
      return new Response(
        JSON.stringify({
          board: staleHttpBoard,
          selectedIds: [],
          ...(match && pendingHeader
            ? { appliedMutation: { mutationId: pendingHeader, ...match } }
            : {}),
        }),
        { status: 200 },
      );
    });

    let disposeStaleHttp!: () => void;
    const staleHttpSession = createRoot((d) => {
      disposeStaleHttp = d;
      return createSession(staleHttpBoard.id);
    });
    onTestFinished(() => disposeStaleHttp());
    flush();

    for (let i = 0; i < 50 && !staleHttpSession.board(); i++) await sleep(10);
    staleHttpSockets[0]?.onopen?.();
    await sleep(10);

    staleHttpSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !releaseStaleHttp; i++) await sleep(5);

    // WS disconnects, external reset replaces disk with project 'b' at rev 2, and WS reconnects!
    staleHttpSockets[0]?.onclose?.();
    staleHttpBoard = {
      ...staleHttpBoard,
      title: 'Synced Reset',
      project: 'b',
      revision: 2,
    };
    for (let i = 0; i < 80 && staleHttpSockets.length < 2; i++) await sleep(10);
    staleHttpSockets[1]?.onopen?.();
    await sleep(25);

    expect(staleHttpSession.board()).toMatchObject({
      title: 'Synced Reset',
      project: 'b',
      revision: 2,
    });

    // Stale HTTP response for rev 7 ('c') arrives late -> must NOT clobber rev 2 ('b')!
    releaseStaleHttp?.();
    await sleep(30);

    expect(staleHttpSession.board()).toMatchObject({
      title: 'Synced Reset',
      project: 'b',
      revision: 2,
    });
    disposeStaleHttp();
  });

  it('preserves explicit saves when tagged WS echo precedes delayed reconnect GET or watcher debounce coalesces external edits', async () => {
    // Case K: Reconnect refresh GET reads 'b' (rev 2 or rev 7) while its response is DELAYED until
    // AFTER 'c' executes and delivers its tagged WS echo (with previousBoard: 'b') while 'c' HTTP
    // response is held; then delayed GET arrives, Undo displays 'b', and saving ('Updated', 'a') or
    // ('Initial', 'a') persists 'a'! Also covers 'c' dispatched mid-reconnect-refresh!
    for (const remoteRev of [2, 7] as const) {
      for (const dispatchMode of ['before-disconnect', 'mid-refresh'] as const) {
        let echoFirstBoard: BoardDocument = {
          ...createBoardDocument({ title: 'Initial', project: 'a' }),
          revision: 6,
        };
        let holdReconnectGet = false;
        let releaseDelayedGet: (() => void) | undefined;
        let releasePatchToServer: (() => void) | undefined;
        let releasePatchHttp: (() => void) | undefined;

        const { sockets: echoFirstSockets } = installBrowserEnv(async (_url, init) => {
          if (init?.method === 'PATCH') {
            const rawBody = typeof init.body === 'string' ? init.body : '{}';
            const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
            const mutId = readMutationHeader(init);
            if (patch.project === 'c') {
              await new Promise<void>((resolve) => {
                releasePatchToServer = resolve;
              });
              const previousBoard = echoFirstBoard;
              echoFirstBoard = applyBoardMetaPatch(echoFirstBoard, patch);
              const executedBoard = echoFirstBoard;
              echoFirstSockets.at(-1)?.onmessage?.({
                data: JSON.stringify({
                  type: 'board:updated',
                  board: executedBoard,
                  mutationId: mutId,
                  previousBoard,
                }),
              });
              flush();
              await new Promise<void>((resolve) => {
                releasePatchHttp = resolve;
              });
              return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
                status: 200,
              });
            }
            const previousBoard = echoFirstBoard;
            echoFirstBoard = applyBoardMetaPatch(echoFirstBoard, patch);
            return new Response(JSON.stringify({ board: echoFirstBoard, previousBoard }), {
              status: 200,
            });
          }
          const snapshotAtGetRead = echoFirstBoard;
          if (holdReconnectGet) {
            holdReconnectGet = false;
            await new Promise<void>((resolve) => {
              releaseDelayedGet = resolve;
            });
          }
          return new Response(JSON.stringify({ board: snapshotAtGetRead, selectedIds: [] }), {
            status: 200,
          });
        });

        let disposeEchoFirst!: () => void;
        const echoFirstSession = createRoot((d) => {
          disposeEchoFirst = d;
          return createSession(echoFirstBoard.id);
        });
        onTestFinished(() => disposeEchoFirst());
        flush();

        for (let i = 0; i < 50 && !echoFirstSession.board(); i++) await sleep(10);
        echoFirstSockets[0]?.onopen?.();
        await sleep(10);

        if (dispatchMode === 'before-disconnect') {
          echoFirstSession.rename('Initial', 'c');
          for (let i = 0; i < 50 && !releasePatchToServer; i++) await sleep(5);
        }

        // Disconnect WS, replace board with 'b', reconnect while holding the refresh GET response!
        echoFirstSockets[0]?.onclose?.();
        echoFirstBoard = {
          ...echoFirstBoard,
          project: 'b',
          revision: remoteRev,
        };
        for (let i = 0; i < 80 && echoFirstSockets.length < 2; i++) await sleep(10);
        holdReconnectGet = true;
        echoFirstSockets[1]?.onopen?.();
        for (let i = 0; i < 50 && !releaseDelayedGet; i++) await sleep(5);

        if (dispatchMode === 'mid-refresh') {
          echoFirstSession.rename('Initial', 'c');
          for (let i = 0; i < 50 && !releasePatchToServer; i++) await sleep(5);
        }

        // Release 'c' PATCH -> delivers tagged WS echo (with previousBoard: 'b') BEFORE GET response!
        releasePatchToServer?.();
        for (let i = 0; i < 50 && !releasePatchHttp; i++) await sleep(5);

        // Now deliver the delayed reconnect GET response, click Undo, and save ('Updated', 'a')!
        releaseDelayedGet?.();
        await sleep(15);

        echoFirstSession.travel(false);
        expect(echoFirstSession.board()?.project).toBe('b');

        echoFirstSession.rename('Updated', 'a');
        expect(echoFirstSession.board()).toMatchObject({ title: 'Updated', project: 'a' });

        releasePatchHttp?.();
        for (let i = 0; i < 80 && echoFirstBoard.project !== 'a'; i++) await sleep(10);
        await sleep(20);

        expect(echoFirstBoard).toMatchObject({ title: 'Updated', project: 'a' });
        expect(echoFirstSession.board()).toMatchObject({ title: 'Updated', project: 'a' });
        disposeEchoFirst();
      }
    }

    // Case L: Continuous connection where external file replacement ('a' -> 'b') and local write ('c')
    // coalesce inside watcher's 120ms debounce window (NO WS broadcast ever emitted for 'b'), and 'c'
    // tagged WS echo (carrying previousBoard: 'b') precedes 'c' HTTP response -> Undo + save 'a' persists 'a'!
    let coalescedBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let releaseCoalescedHttp: (() => void) | undefined;

    const { sockets: coalescedSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        if (patch.project === 'c') {
          // Simulate external file edit to 'b' on disk right before BoardStore reads current board,
          // coalesced inside watcher's 120ms debounce so 'b' itself was never broadcast over WS!
          coalescedBoard = { ...coalescedBoard, project: 'b', revision: 1 };
          const previousBoard = coalescedBoard;
          coalescedBoard = applyBoardMetaPatch(coalescedBoard, patch);
          const executedBoard = coalescedBoard;
          coalescedSockets[0]?.onmessage?.({
            data: JSON.stringify({
              type: 'board:updated',
              board: executedBoard,
              mutationId: mutId,
              previousBoard,
            }),
          });
          flush();
          await new Promise<void>((resolve) => {
            releaseCoalescedHttp = resolve;
          });
          return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
            status: 200,
          });
        }
        const previousBoard = coalescedBoard;
        coalescedBoard = applyBoardMetaPatch(coalescedBoard, patch);
        return new Response(JSON.stringify({ board: coalescedBoard, previousBoard }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ board: coalescedBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeCoalesced!: () => void;
    const coalescedSession = createRoot((d) => {
      disposeCoalesced = d;
      return createSession(coalescedBoard.id);
    });
    onTestFinished(() => disposeCoalesced());
    flush();

    for (let i = 0; i < 50 && !coalescedSession.board(); i++) await sleep(10);

    coalescedSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !releaseCoalescedHttp; i++) await sleep(5);

    coalescedSession.travel(false);
    expect(coalescedSession.board()?.project).toBe('b');

    coalescedSession.rename('Updated', 'a');
    expect(coalescedSession.board()).toMatchObject({ title: 'Updated', project: 'a' });

    releaseCoalescedHttp?.();
    for (let i = 0; i < 80 && coalescedBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(coalescedBoard).toMatchObject({ title: 'Updated', project: 'a' });
    expect(coalescedSession.board()).toMatchObject({ title: 'Updated', project: 'a' });
    disposeCoalesced();
  });

  it('preserves explicit project saves when an unrelated WS broadcast arrives after an offline-executed write and before reconnect GET completes', async () => {
    for (const submitTiming of ['after-releasing-get', 'before-releasing-get'] as const) {
      for (const nextTitle of ['Updated', 'Initial'] as const) {
        let boardState: BoardDocument = {
          ...createBoardDocument({ title: 'Initial', project: 'a' }),
          revision: 6,
        };
        const appliedHistory = new Map<
          string,
          { previousBoard: BoardDocument; board: BoardDocument }
        >();
        let holdReconnectGet = false;
        let releaseReconnectGet: (() => void) | undefined;
        let allowFirstPatchToExecute: (() => void) | undefined;
        let releaseFirstPatchHttp: (() => void) | undefined;
        let heldFirstC = false;

        const { sockets } = installBrowserEnv(
          async (_url, init) => {
            if (init?.method === 'PATCH') {
              const rawBody = typeof init.body === 'string' ? init.body : '{}';
              const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
              const mutId = readMutationHeader(init);
              if (patch.project === 'c' && !heldFirstC) {
                heldFirstC = true;
                await new Promise<void>((resolve) => {
                  allowFirstPatchToExecute = resolve;
                });
                const previousBoard = boardState;
                boardState = applyBoardMetaPatch(boardState, patch);
                const executedBoard = boardState;
                if (mutId) appliedHistory.set(mutId, { previousBoard, board: executedBoard });
                await new Promise<void>((resolve) => {
                  releaseFirstPatchHttp = resolve;
                });
                return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
                  status: 200,
                });
              }
              const previousBoard = boardState;
              boardState = applyBoardMetaPatch(boardState, patch);
              if (mutId) appliedHistory.set(mutId, { previousBoard, board: boardState });
              return new Response(JSON.stringify({ board: boardState, previousBoard }), {
                status: 200,
              });
            }
            const pendingHeader =
              init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)
                ? init.headers['X-WB-Pending-Mutation-Id']
                : undefined;
            const snapshotAtRead = boardState;
            const match = pendingHeader ? appliedHistory.get(pendingHeader) : undefined;
            if (holdReconnectGet) {
              holdReconnectGet = false;
              await new Promise<void>((resolve) => {
                releaseReconnectGet = resolve;
              });
            }
            return new Response(
              JSON.stringify({
                board: snapshotAtRead,
                selectedIds: [],
                ...(match && pendingHeader
                  ? { appliedMutation: { mutationId: pendingHeader, ...match } }
                  : {}),
              }),
              { status: 200 },
            );
          },
          (sock, raw) => {
            const msg = JSON.parse(raw) as {
              type: string;
              boardId: string;
              pendingMutationId?: string;
            };
            if (msg.type === 'subscribe' && msg.pendingMutationId) {
              const match = appliedHistory.get(msg.pendingMutationId);
              if (match) {
                sock.onmessage?.({
                  data: JSON.stringify({
                    type: 'mutation:applied',
                    boardId: msg.boardId,
                    appliedMutation: { mutationId: msg.pendingMutationId, ...match },
                  }),
                });
              }
            }
          },
        );

        let dispose!: () => void;
        const session = createRoot((d) => {
          dispose = d;
          return createSession(boardState.id);
        });
        onTestFinished(() => dispose());
        flush();

        for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
        sockets[0]?.onopen?.();
        await sleep(10);

        // 1. Submit 'c', disconnect WS before PATCH executes, then execute PATCH while holding HTTP response
        session.rename('Initial', 'c');
        for (let i = 0; i < 50 && !allowFirstPatchToExecute; i++) await sleep(5);
        sockets[0]?.onclose?.();
        allowFirstPatchToExecute?.();
        for (let i = 0; i < 50 && !releaseFirstPatchHttp; i++) await sleep(5);

        // 1b. Second browser editor performs 16 intervening label edits while first is disconnected!
        for (let idx = 0; idx < 16; idx++) {
          const prev = boardState;
          boardState = applyOperations(boardState, [
            {
              op: 'defineLabel',
              label: { id: `lbl_other_${idx}`, name: `L${idx}`, color: 'blue' },
            },
          ]).board;
          appliedHistory.set(`other_tab_mut_${idx}`, { previousBoard: prev, board: boardState });
        }

        // 2. Reconnect and hold the reconnect GET response (subscribe immediately delivers mutation:applied!)
        for (let i = 0; i < 80 && sockets.length < 2; i++) await sleep(10);
        holdReconnectGet = true;
        sockets[1]?.onopen?.();
        for (let i = 0; i < 50 && !releaseReconnectGet; i++) await sleep(5);

        // 3. Undo to 'a'
        session.travel(false);
        expect(session.board()?.project).toBe('a');

        // 4. Create an unrelated sticky and deliver its untagged WS broadcast BEFORE releasing the reconnect GET
        boardState = applyOperations(boardState, [
          { op: 'upsert', element: { id: 's_unrelated', type: 'sticky', text: 'Unrelated' } },
        ]).board;
        sockets[1]?.onmessage?.({
          data: JSON.stringify({
            type: 'board:updated',
            board: boardState,
          }),
        });
        flush();

        // Projection must STILL show 'a' + s_unrelated (never rebased onto 'c'!)
        expect(session.board()?.project).toBe('a');
        expect(session.board()?.elements.s_unrelated).toBeDefined();

        // 5. Test both submitting before releasing GET and releasing GET before submitting
        if (submitTiming === 'before-releasing-get') {
          session.rename(nextTitle, 'c');
          releaseReconnectGet?.();
          await sleep(15);
        } else {
          releaseReconnectGet?.();
          await sleep(15);
          session.rename(nextTitle, 'c');
        }
        expect(session.board()).toMatchObject({ title: nextTitle, project: 'c' });

        releaseFirstPatchHttp?.();
        for (let i = 0; i < 80 && boardState.project !== 'c'; i++) await sleep(10);
        await sleep(30);

        expect(boardState).toMatchObject({ title: nextTitle, project: 'c' });
        expect(boardState.elements.s_unrelated).toBeDefined();
        expect(session.board()).toMatchObject({ title: nextTitle, project: 'c' });
        dispose();
      }
    }
  });
});
