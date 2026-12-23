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
  richTextEqual,
  type BoardDocument,
  type BoardElement,
  type BoardOperation,
  type UpdateBoardMetaInput,
} from '../../src/shared';
import { createSession } from '../../src/web/board/session';
import { metadataDiff, restore } from '../../src/web/board/state/undo';
import { editKey, matchHistoryShortcut } from '../../src/web/ui/editKey';
import { runSeededSteps, stepSeedArb } from '../shared/propertyGenerators';

import { unsavedText } from '../../src/web/board/state/sync';

it('recovers text from failed creations and labels but leaves rich edit recovery to the editor', () => {
  const change: BoardOperation[] = [
    {
      op: 'upsert',
      element: {
        type: 'sticky',
        text: [{ runs: [{ text: 'Draft', bold: true }] }],
      },
    },
    { op: 'update', id: 'edge', patch: { label: 'link' } },
  ];
  const first = { kind: 'commit' as const, change, entryId: 'write' };
  expect(unsavedText({ pending: [first] })).toEqual(['Draft', 'link']);
  expect(unsavedText({ pending: [first], editingCommitEntryId: 'write' })).toEqual([]);
  expect(unsavedText({ pending: [{ ...first, echoed: true }] })).toEqual([]);
});

function normalizeElementsForComparison(
  elements: BoardDocument['elements'],
): Record<string, BoardElement> {
  const normalized: Record<string, BoardElement> = {};
  for (const [id, el] of Object.entries(elements)) {
    const copy: Record<string, unknown> = { ...el, sectionId: el.sectionId ?? null };
    if (el.type === 'connector' && !el.label) delete copy.label;
    if (el.type === 'image' && !el.alt) delete copy.alt;
    if (el.type === 'shape') {
      if (el.fillStyle === 'solid') delete copy.fillStyle;
      if (el.borderStyle === 'solid') delete copy.borderStyle;
    }
    if (el.type === 'sticky' || el.type === 'shape') {
      if (el.textAlign === 'center') delete copy.textAlign;
      if (el.fontSize === 'md') delete copy.fontSize;
    }
    if (el.type === 'text' && el.textAlign === 'left') delete copy.textAlign;
    normalized[id] = copy as BoardElement;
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

  it('undoes and redoes a bend and port change independently of concurrent edits', () => {
    const original = applyOperations(board, [
      {
        op: 'upsert',
        element: {
          id: 'edge',
          type: 'connector',
          start: { kind: 'box', id: 'a', side: 'right' },
          end: { kind: 'box', id: 'b' },
        },
      },
    ]).board;
    const bend = { x: 5, y: 300 };
    const start = { kind: 'box' as const, id: 'a', side: 'right' as const, offset: 0.7 };
    const edited = applyOperations(original, [
      { op: 'update', id: 'edge', patch: { waypoint: bend, start } },
    ]).board;
    const remote = applyOperations(edited, [
      { op: 'update', id: 'edge', patch: { label: 'external' } },
    ]).board;
    const undone = applyOperations(remote, restore(edited, original, remote)).board;
    expect(undone.elements.edge).toEqual({ ...original.elements.edge, label: 'external' });
    const redone = applyOperations(undone, restore(original, edited, undone)).board;
    expect(redone.elements.edge).toEqual(remote.elements.edge);
    const newer = applyOperations(remote, [
      { op: 'update', id: 'edge', patch: { waypoint: { x: 1, y: 2 } } },
    ]).board;
    const kept = applyOperations(newer, restore(edited, original, newer)).board;
    expect(kept.elements.edge).toMatchObject({ waypoint: { x: 1, y: 2 }, label: 'external' });
  });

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

  it('does not shrink box height or width when text restoration is skipped due to concurrent remote text edit', () => {
    const before = applyOperations(createBoardDocument({ title: 'NoClip' }), [
      {
        op: 'upsert',
        element: { id: 'card', type: 'sticky', text: 'Short', x: 0, y: 0, width: 160, height: 120 },
      },
      {
        op: 'upsert',
        element: { id: 'lbl', type: 'text', text: 'Hi', x: 0, y: 200, width: 80, height: 32 },
      },
    ]).board;

    // User expands text (auto-grows sticky height and text width/height)
    const after = applyOperations(before, [
      {
        op: 'update',
        id: 'card',
        patch: {
          text: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8',
        },
      },
      {
        op: 'update',
        id: 'lbl',
        patch: {
          text: 'A much wider text label that expands the standalone text width',
        },
      },
    ]).board;
    const afterCard = after.elements.card!;
    const afterLbl = after.elements.lbl!;
    expect('height' in afterCard && afterCard.height).toBeGreaterThan(120);
    expect('width' in afterLbl && afterLbl.width).toBeGreaterThan(80);

    // Remote actor edits text to another long string of the exact same box size
    const live = applyOperations(after, [
      {
        op: 'update',
        id: 'card',
        patch: {
          text: 'Agent 1\nAgent 2\nAgent 3\nAgent 4\nAgent 5\nAgent 6\nAgent 7\nAgent 8',
          height: 'height' in afterCard ? afterCard.height : 240,
        },
      },
      {
        op: 'update',
        id: 'lbl',
        patch: {
          text: 'Agent replacement label keeping the expanded standalone text width',
          width: 'width' in afterLbl ? afterLbl.width : 300,
          height: 'height' in afterLbl ? afterLbl.height : 32,
        },
      },
    ]).board;

    const ops = BoardOperationSchema.array().parse(restore(after, before, live));
    const merged = applyOperations(live, ops).board;
    expect(merged.elements.card).toMatchObject({
      text: 'Agent 1\nAgent 2\nAgent 3\nAgent 4\nAgent 5\nAgent 6\nAgent 7\nAgent 8',
      height: 'height' in afterCard ? afterCard.height : 240,
    });
    expect(merged.elements.lbl).toMatchObject({
      text: 'Agent replacement label keeping the expanded standalone text width',
      width: 'width' in afterLbl ? afterLbl.width : 300,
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
      {
        op: 'upsert',
        element: {
          id: 'c_agent',
          type: 'connector',
          start: { kind: 'box', id: 'anchor' },
          end: { kind: 'box', id: 'n1' },
        },
      },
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
      {
        op: 'upsert',
        element: {
          id: 'c',
          type: 'connector',
          start: { kind: 'box', id: 'a' },
          end: { kind: 'box', id: 'b' },
        },
      },
    ]).board;
    const after = applyOperations(before, [
      { op: 'upsert', element: { id: 'n1', type: 'sticky', text: 'New target' } },
      { op: 'update', id: 'c', patch: { end: { kind: 'box', id: 'n1' } } },
    ]).board;

    const undone = applyOperations(after, restore(after, before, after)).board;
    expect(undone.elements.n1).toBeUndefined();
    expect(undone.elements.c).toMatchObject({
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'b' },
    });
  });

  it('restores same-ID type replacements and property type redefinitions in a single batch', () => {
    const before = applyOperations(createBoardDocument({ title: 'TypeChange' }), [
      { op: 'defineProperty', property: { id: 'p1', name: 'Score', type: 'number' } },
      {
        op: 'upsert',
        element: { id: 'e1', type: 'shape', text: 'Box', properties: { p1: 42 } },
      },
      { op: 'upsert', element: { id: 'e2', type: 'sticky', text: 'Peer' } },
      {
        op: 'upsert',
        element: {
          id: 'c1',
          type: 'connector',
          start: { kind: 'box', id: 'e1' },
          end: { kind: 'box', id: 'e2' },
        },
      },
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
      {
        op: 'upsert',
        element: {
          id: 'x',
          type: 'connector',
          start: { kind: 'box', id: 'y' },
          end: { kind: 'box', id: 'z' },
        },
      },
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
            !richTextEqual(currentEl.text, afterEl.text) &&
            !richTextEqual(mergedEl.text, currentEl.text)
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
    const navigatedPaths: string[] = [];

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

    class StubPopStateEvent extends Event {
      constructor(type: string) {
        super(type);
      }
    }

    const windowTarget = new EventTarget();
    Object.assign(globalThis, {
      location: { protocol: 'http:', host: '127.0.0.1:43817' },
      history: {
        pushState: (_state: unknown, _unused: string, url: string) => {
          navigatedPaths.push(url);
        },
      },
      PopStateEvent: StubPopStateEvent,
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
      Reflect.deleteProperty(globalThis, 'history');
      Reflect.deleteProperty(globalThis, 'PopStateEvent');
      Reflect.deleteProperty(globalThis, 'window');
    });
    return { sockets, navigatedPaths };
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
    let resolvePatchC:
      | ((payload: { board: BoardDocument; previousBoard: BoardDocument }) => void)
      | undefined;
    let cMutationId: string | undefined;

    const { sockets: echoSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          cMutationId = readMutationHeader(init);
          const payload = await new Promise<{
            board: BoardDocument;
            previousBoard: BoardDocument;
          }>((resolve) => {
            resolvePatchC = resolve;
          });
          return new Response(JSON.stringify(payload), { status: 200 });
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
    const cPreviousDoc = echoBoard;
    echoBoard = applyBoardMetaPatch(echoBoard, { project: 'c' });
    const cResponseDoc = echoBoard;
    echoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: echoBoard, mutationId: cMutationId }),
    });
    flush();

    // Optimistic projection must STILL show 'b' (not revert to stale 'a'), so saving 'a' sends { project: 'a' }!
    expect(echoSession.board()?.project).toBe('b');
    echoSession.rename('Initial', 'a');
    expect(echoSession.board()?.project).toBe('a');

    resolvePatchC?.({ board: cResponseDoc, previousBoard: cPreviousDoc });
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
    let resolveSecondC:
      | ((payload: { board: BoardDocument; previousBoard: BoardDocument }) => void)
      | undefined;
    let secondCMutationId: string | undefined;

    const { sockets: staleSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        if (patch.project === 'c') {
          cPatchCount++;
          if (cPatchCount === 2) {
            secondCMutationId = mutId;
            const payload = await new Promise<{
              board: BoardDocument;
              previousBoard: BoardDocument;
            }>((resolve) => {
              resolveSecondC = resolve;
            });
            return new Response(JSON.stringify(payload), { status: 200 });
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

    const secondCPrevious = staleEchoBoard;
    staleEchoBoard = applyBoardMetaPatch(staleEchoBoard, { project: 'c' });
    const secondCResponse = staleEchoBoard;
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

    resolveSecondC?.({ board: secondCResponse, previousBoard: secondCPrevious });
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
    let resolveInflightResetC:
      | ((payload: { board: BoardDocument; previousBoard: BoardDocument }) => void)
      | undefined;
    let inflightResetCMutId: string | undefined;

    const { sockets: inflightResetSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          inflightResetCMutId = readMutationHeader(init);
          const payload = await new Promise<{
            board: BoardDocument;
            previousBoard: BoardDocument;
          }>((resolve) => {
            resolveInflightResetC = resolve;
          });
          return new Response(JSON.stringify(payload), { status: 200 });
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
    const inflightResetCPrev = inflightResetBoard;
    inflightResetBoard = applyBoardMetaPatch(inflightResetBoard, { project: 'c' });
    const inflightResetCResp = inflightResetBoard;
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

    resolveInflightResetC?.({ board: inflightResetCResp, previousBoard: inflightResetCPrev });
    for (let i = 0; i < 80 && inflightResetBoard.project !== 'a'; i++) await sleep(10);
    await sleep(20);

    expect(inflightResetBoard.project).toBe('a');
    expect(inflightResetSession.board()?.project).toBe('a');
    disposeInflightReset();
  });

  it('preserves explicit saves when watcher debounce coalesces external edits and converges cleanly across Tier-2 WS disconnects', async () => {
    // Tier 1 (watcher 120ms debounce coalescing): Continuous connection where external file replacement
    // ('a' -> 'b') and local write ('c') coalesce without an intermediate WS broadcast for 'b', and
    // 'c' tagged WS echo (carrying previousBoard: 'b') precedes 'c' HTTP response -> Undo + save 'a' persists 'a'!
    let coalescedBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let releaseCoalescedHttp: (() => void) | undefined;

    const { sockets: coalescedSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        if (patch.project === 'c') {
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

    // Tier 2 (fail-safe resync across disconnect + offline execution + lower-revision file restore):
    // Start at 'a' (rev 6), submit 'c', disconnect WS, remote 'b' (rev 7) + execute 'c' (rev 8) while
    // holding 'c' HTTP response, restore original rev 6 ('a'), reconnect (holding GET), add sticky
    // (rev 7 'a' + sticky), release delayed HTTP & GET -> never overwrites 'a' with stale 'b' or 'c',
    // and converges cleanly to authoritative server board!
    let disconnBoard: BoardDocument = {
      ...createBoardDocument({ title: 'Initial', project: 'a' }),
      revision: 6,
    };
    let allowOfflineExec: (() => void) | undefined;
    let releaseStaleHttp: (() => void) | undefined;
    let holdReconnectGet = false;
    let releaseReconnectGet: (() => void) | undefined;

    const { sockets: disconnSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.project === 'c') {
          await new Promise<void>((resolve) => {
            allowOfflineExec = resolve;
          });
          const previousBoard = disconnBoard;
          disconnBoard = applyBoardMetaPatch(disconnBoard, patch);
          const executedBoard = disconnBoard;
          await new Promise<void>((resolve) => {
            releaseStaleHttp = resolve;
          });
          return new Response(JSON.stringify({ board: executedBoard, previousBoard }), {
            status: 200,
          });
        }
        const previousBoard = disconnBoard;
        disconnBoard = applyBoardMetaPatch(disconnBoard, patch);
        return new Response(JSON.stringify({ board: disconnBoard, previousBoard }), {
          status: 200,
        });
      }
      const snapshot = disconnBoard;
      if (holdReconnectGet) {
        holdReconnectGet = false;
        await new Promise<void>((resolve) => {
          releaseReconnectGet = resolve;
        });
      }
      return new Response(JSON.stringify({ board: snapshot, selectedIds: [] }), { status: 200 });
    });

    let disposeDisconn!: () => void;
    const disconnSession = createRoot((d) => {
      disposeDisconn = d;
      return createSession(disconnBoard.id);
    });
    onTestFinished(() => disposeDisconn());
    flush();

    for (let i = 0; i < 50 && !disconnSession.board(); i++) await sleep(10);
    disconnSockets[0]?.onopen?.();
    await sleep(10);

    disconnSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && !allowOfflineExec; i++) await sleep(5);
    disconnSockets[0]?.onclose?.();

    // Remote 'b' (rev 7), offline execution of 'c' (rev 8), then external restore back to rev 6 ('a')
    disconnBoard = applyBoardMetaPatch(disconnBoard, { project: 'b' });
    allowOfflineExec?.();
    for (let i = 0; i < 50 && !releaseStaleHttp; i++) await sleep(5);
    disconnBoard = { ...disconnBoard, project: 'a', revision: 6 };

    for (let i = 0; i < 80 && disconnSockets.length < 2; i++) await sleep(10);
    holdReconnectGet = true;
    disconnSockets[1]?.onopen?.();
    for (let i = 0; i < 50 && !releaseReconnectGet; i++) await sleep(5);

    disconnSession.travel(false);
    disconnBoard = applyOperations(disconnBoard, [
      { op: 'upsert', element: { id: 's_post_restore', type: 'sticky', text: 'Restored' } },
    ]).board;
    disconnSockets[1]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: disconnBoard }),
    });
    flush();

    disconnSession.rename('Updated', 'a');
    releaseStaleHttp?.();
    releaseReconnectGet?.();
    for (let i = 0; i < 80 && disconnBoard.title !== 'Updated'; i++) await sleep(10);
    await sleep(30);

    expect(disconnBoard).toMatchObject({ title: 'Updated', project: 'a' });
    expect(disconnBoard.elements.s_post_restore).toBeDefined();
    expect(disconnSession.board()).toEqual(disconnBoard);
    disposeDisconn();
  });

  it('preserves explicit saves during in-flight Undo after remote updates and refreshes on server restart when WS opened mid-initial-GET', async () => {
    // Part 1 (Finding 1 regression): Commit 'a' -> 'c', dispatch Undo ('c' -> 'a') and hold its HTTP PATCH,
    // deliver remote 'b' then 'c' over WS while Undo PATCH { project: 'a' } is still in flight,
    // then explicitly save 'c' -> must queue { project: 'c' } behind in-flight Undo and persist 'c'!
    let undoRaceBoard = createBoardDocument({ title: 'Initial', project: 'a' });
    let holdUndoPatch = false;
    let releaseUndoPatch: (() => void) | undefined;

    const { sockets: undoSockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        const mutId = readMutationHeader(init);
        if (holdUndoPatch && patch.project === 'a') {
          holdUndoPatch = false;
          await new Promise<void>((resolve) => {
            releaseUndoPatch = resolve;
          });
        }
        const previousBoard = undoRaceBoard;
        undoRaceBoard = applyBoardMetaPatch(undoRaceBoard, patch);
        undoSockets[0]?.onmessage?.({
          data: JSON.stringify({
            type: 'board:updated',
            board: undoRaceBoard,
            mutationId: mutId,
            previousBoard,
          }),
        });
        return new Response(JSON.stringify({ board: undoRaceBoard, previousBoard }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ board: undoRaceBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeUndoRace!: () => void;
    const undoSession = createRoot((d) => {
      disposeUndoRace = d;
      return createSession(undoRaceBoard.id);
    });
    onTestFinished(() => disposeUndoRace());
    flush();

    for (let i = 0; i < 50 && !undoSession.board(); i++) await sleep(10);
    undoSockets[0]?.onopen?.();
    await sleep(10);

    undoSession.rename('Initial', 'c');
    for (let i = 0; i < 50 && undoRaceBoard.project !== 'c'; i++) await sleep(10);

    // Dispatch Undo ('c' -> 'a') and hold its HTTP request before server execution
    holdUndoPatch = true;
    undoSession.travel(false);
    for (let i = 0; i < 50 && !releaseUndoPatch; i++) await sleep(5);

    // Remote changes server to 'b' then 'c' while Undo PATCH { project: 'a' } is in flight!
    undoRaceBoard = applyBoardMetaPatch(undoRaceBoard, { project: 'b' });
    undoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: undoRaceBoard }),
    });
    undoRaceBoard = applyBoardMetaPatch(undoRaceBoard, { project: 'c' });
    undoSockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: undoRaceBoard }),
    });
    flush();

    // Displayed state must still reflect in-flight Undo ('a'), so explicitly saving 'c' queues { project: 'c' }!
    expect(undoSession.board()?.project).toBe('a');
    undoSession.rename('Initial', 'c');
    expect(undoSession.board()?.project).toBe('c');

    releaseUndoPatch?.();
    await sleep(30);
    expect(undoRaceBoard.project).toBe('c');
    expect(undoSession.board()?.project).toBe('c');
    disposeUndoRace();

    // Part 2 (Finding 2 regression): WS opens BEFORE initial GET completes (queuing refresh),
    // then later the server restarts with zero pending writes -> reconnect MUST issue GET and load V2!
    let restartBoard = createBoardDocument({ title: 'Boot V1', project: 'a' });
    let getCount = 0;
    let releaseInitialGet: (() => void) | undefined;

    const { sockets: restartSockets } = installBrowserEnv(async () => {
      getCount += 1;
      if (getCount === 1) {
        await new Promise<void>((resolve) => {
          releaseInitialGet = resolve;
        });
      }
      return new Response(JSON.stringify({ board: restartBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeRestart!: () => void;
    const restartSession = createRoot((d) => {
      disposeRestart = d;
      return createSession(restartBoard.id);
    });
    onTestFinished(() => disposeRestart());
    flush();

    for (let i = 0; i < 50 && !releaseInitialGet; i++) await sleep(5);
    // WS opens while initial GET #1 is still in flight!
    restartSockets[0]?.onopen?.();
    flush();
    releaseInitialGet?.();

    for (let i = 0; i < 50 && getCount < 2; i++) await sleep(10);
    await sleep(10);
    expect(restartSession.board()?.title).toBe('Boot V1');

    // Simulate server restart with new disk state, zero pending client writes, AND first reconnect GET aborted!
    const getsBeforeRestart = getCount;
    let failNextReconnectGet = true;
    restartSockets[0]?.onclose?.();
    restartBoard = applyBoardMetaPatch(restartBoard, { title: 'Restarted V2', project: 'b' });

    // Wrap fetch so the first reconnect GET fails transiently, verifying automatic 250ms resync retry!
    const baseFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (failNextReconnectGet) {
        failNextReconnectGet = false;
        getCount += 1;
        return new Response(JSON.stringify({ error: { code: 'ABORTED', message: 'aborted' } }), {
          status: 503,
        });
      }
      return baseFetch(input, init);
    };

    for (let i = 0; i < 80 && restartSockets.length < 2; i++) await sleep(10);
    restartSockets[1]?.onopen?.();

    for (let i = 0; i < 80 && restartSession.board()?.title !== 'Restarted V2'; i++) {
      await sleep(10);
    }
    expect(getCount).toBeGreaterThanOrEqual(getsBeforeRestart + 2);
    expect(restartSession.online()).toBe(true);
    expect(restartSession.board()).toMatchObject({ title: 'Restarted V2', project: 'b' });
    disposeRestart();

    // Part 3 (Finding 1 v2 regression): Delay first PATCH, enqueue second save, dispose session
    // (simulating navigating back to Home '/'), then release first PATCH -> BOTH saves must persist!
    let navBoard = createBoardDocument({ title: 'Title 0', project: 'a' });
    let releaseFirstPatch: (() => void) | undefined;

    installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        if (patch.title === 'Title 1') {
          await new Promise<void>((resolve) => {
            releaseFirstPatch = resolve;
          });
        }
        const previousBoard = navBoard;
        navBoard = applyBoardMetaPatch(navBoard, patch);
        return new Response(JSON.stringify({ board: navBoard, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: navBoard, selectedIds: [] }), { status: 200 });
    });

    let disposeNav!: () => void;
    const navSession = createRoot((d) => {
      disposeNav = d;
      return createSession(navBoard.id);
    });
    flush();

    for (let i = 0; i < 50 && !navSession.board(); i++) await sleep(10);
    navSession.rename('Title 1', 'a');
    for (let i = 0; i < 50 && !releaseFirstPatch; i++) await sleep(5);
    navSession.rename('Title 2', 'a');
    // User navigates back to Boards list before first PATCH completes
    disposeNav();
    releaseFirstPatch?.();

    for (let i = 0; i < 50 && navBoard.title !== 'Title 2'; i++) await sleep(10);
    expect(navBoard.title).toBe('Title 2');

    // Part 4 (Tier 2 offline deletion 404 convergence): Board loads, server restarts with board deleted
    // (returning HTTP 404 on reconnect GET) -> must clear stale board, navigate to '/', and NOT spin-retry!
    const removedBoard = createBoardDocument({ title: 'Soon Deleted', project: 'a' });
    let boardDeletedOnServer = false;
    let postDelete404Gets = 0;

    const { sockets: delSockets, navigatedPaths } = installBrowserEnv(async () => {
      if (boardDeletedOnServer) {
        postDelete404Gets += 1;
        return new Response(
          JSON.stringify({ error: `board "${removedBoard.id}" does not exist` }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify({ board: removedBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeDel!: () => void;
    const delSession = createRoot((d) => {
      disposeDel = d;
      return createSession(removedBoard.id);
    });
    onTestFinished(() => disposeDel());
    flush();

    for (let i = 0; i < 50 && !delSession.board(); i++) await sleep(10);
    delSockets[0]?.onopen?.();
    await sleep(10);
    expect(delSession.board()?.title).toBe('Soon Deleted');

    // Server stops, board is deleted on disk, server restarts -> reconnect GET returns 404!
    delSockets[0]?.onclose?.();
    boardDeletedOnServer = true;
    for (let i = 0; i < 80 && delSockets.length < 2; i++) await sleep(10);
    delSockets[1]?.onopen?.();

    for (let i = 0; i < 50 && !navigatedPaths.includes('/'); i++) await sleep(10);
    await sleep(320);
    expect(navigatedPaths).toContain('/');
    expect(delSession.board()).toBeUndefined();
    expect(postDelete404Gets).toBe(1);
    disposeDel();

    // Part 5 (Stale reconnect 404 after WS restore + queued saves): Delay reconnect 404, restore board over WS,
    // enqueue two title saves (first PATCH delayed), then release the stale 404 -> must NOT navigate or drop Save 2!
    let restoredBoard = createBoardDocument({ title: 'Before Restore', project: 'a' });
    let holdStale404 = false;
    let releaseStale404: (() => void) | undefined;
    let releaseSave1Patch: (() => void) | undefined;

    const { sockets: stale404Sockets, navigatedPaths: stale404Nav } = installBrowserEnv(
      async (_url, init) => {
        if (init?.method === 'PATCH') {
          const rawBody = typeof init.body === 'string' ? init.body : '{}';
          const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
          if (patch.title === 'Restored Save 1') {
            await new Promise<void>((resolve) => {
              releaseSave1Patch = resolve;
            });
          }
          const previousBoard = restoredBoard;
          restoredBoard = applyBoardMetaPatch(restoredBoard, patch);
          return new Response(JSON.stringify({ board: restoredBoard, previousBoard }), {
            status: 200,
          });
        }
        if (holdStale404) {
          holdStale404 = false;
          await new Promise<void>((resolve) => {
            releaseStale404 = resolve;
          });
          return new Response(
            JSON.stringify({ error: `board "${restoredBoard.id}" does not exist` }),
            { status: 404 },
          );
        }
        return new Response(JSON.stringify({ board: restoredBoard, selectedIds: [] }), {
          status: 200,
        });
      },
    );

    let disposeStale404!: () => void;
    const stale404Session = createRoot((d) => {
      disposeStale404 = d;
      return createSession(restoredBoard.id);
    });
    onTestFinished(() => disposeStale404());
    flush();

    for (let i = 0; i < 50 && !stale404Session.board(); i++) await sleep(10);
    stale404Sockets[0]?.onopen?.();
    await sleep(10);

    // Disconnect and reconnect while reconnect GET is delayed and will return a stale 404
    stale404Sockets[0]?.onclose?.();
    holdStale404 = true;
    for (let i = 0; i < 80 && stale404Sockets.length < 2; i++) await sleep(10);
    stale404Sockets[1]?.onopen?.();
    for (let i = 0; i < 50 && !releaseStale404; i++) await sleep(5);

    // File-sync restores board over WS, and user submits two saves!
    restoredBoard = applyBoardMetaPatch(restoredBoard, { title: 'Restored Via Sync' });
    stale404Sockets[1]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: restoredBoard }),
    });
    flush();
    stale404Session.rename('Restored Save 1', 'a');
    for (let i = 0; i < 50 && !releaseSave1Patch; i++) await sleep(5);
    stale404Session.rename('Restored Save 2', 'a');

    // Release delayed stale 404, then release Save 1 PATCH -> Save 2 must persist and stay on board!
    releaseStale404?.();
    await sleep(15);
    expect(stale404Nav).toEqual([]);
    expect(stale404Session.board()?.title).toBe('Restored Save 2');

    releaseSave1Patch?.();
    for (let i = 0; i < 50 && restoredBoard.title !== 'Restored Save 2'; i++) await sleep(10);
    await sleep(20);
    expect(stale404Nav).toEqual([]);
    expect(restoredBoard.title).toBe('Restored Save 2');
    expect(stale404Session.board()?.title).toBe('Restored Save 2');
    disposeStale404();

    // Part 6 (Initial 404 arriving after WS subscription when file-sync restored board before WS open):
    // Queued post-subscribe refresh must NOT be dropped by the initial 404!
    const lateSyncedBoard = createBoardDocument({ title: 'Synced Before Subscribe', project: 'a' });
    let initial404Sent = false;
    let releaseInitial404: (() => void) | undefined;

    const { sockets: bootSockets } = installBrowserEnv(async () => {
      if (!initial404Sent) {
        initial404Sent = true;
        await new Promise<void>((resolve) => {
          releaseInitial404 = resolve;
        });
        return new Response(
          JSON.stringify({ error: `board "${lateSyncedBoard.id}" does not exist` }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify({ board: lateSyncedBoard, selectedIds: [] }), {
        status: 200,
      });
    });

    let disposeBoot!: () => void;
    const bootSession = createRoot((d) => {
      disposeBoot = d;
      return createSession(lateSyncedBoard.id);
    });
    onTestFinished(() => disposeBoot());
    flush();

    for (let i = 0; i < 50 && !releaseInitial404; i++) await sleep(5);
    // File sync restores the board right before WS opens and queues post-subscribe refresh!
    bootSockets[0]?.onopen?.();
    flush();
    releaseInitial404?.();

    for (let i = 0; i < 50 && !bootSession.board(); i++) await sleep(10);
    expect(bootSession.board()?.title).toBe('Synced Before Subscribe');
    expect(bootSession.error()).toBe('');
    disposeBoot();
  });

  it('tracks board editing session through WS remote conflict, HTTP save failure recovery, and successful commit', async () => {
    let serverBoard: BoardDocument = applyOperations(
      createBoardDocument({ title: 'Edit Session' }),
      [{ op: 'upsert', element: { id: 's1', type: 'sticky', text: 'Original', color: 'yellow' } }],
    ).board;
    let failNextPost = false;

    const { sockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'POST') {
        if (failNextPost) {
          failNextPost = false;
          return new Response(JSON.stringify({ error: 'Temporary write failure' }), {
            status: 500,
          });
        }
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const body = JSON.parse(rawBody) as { operations: BoardOperation[] };
        const applied = applyOperations(serverBoard, body.operations);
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
    sockets[0]?.onopen?.();

    expect(session.startEdit('s1', 'canvas')).toBe(true);
    session.updateEditDraft([{ runs: [{ text: 'Local rich draft', bold: true }] }]);

    // Remote non-text color update does not mark conflict
    serverBoard = applyOperations(serverBoard, [
      { op: 'update', id: 's1', patch: { color: 'blue' } },
    ]).board;
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: serverBoard }),
    });
    expect(session.editing()).toMatchObject({
      status: 'active',
      draftText: [{ runs: [{ text: 'Local rich draft', bold: true }] }],
    });
    expect(session.editing()).not.toHaveProperty('remoteConflictText');

    // Remote text update flags conflict while preserving local draft
    serverBoard = applyOperations(serverBoard, [
      { op: 'update', id: 's1', patch: { text: 'CLI edit' } },
    ]).board;
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'board:updated', board: serverBoard }),
    });
    expect(session.editing()).toMatchObject({
      status: 'active',
      remoteConflictText: 'CLI edit',
      draftText: [{ runs: [{ text: 'Local rich draft', bold: true }] }],
    });

    // Failed commit restores active draft with saveError
    failNextPost = true;
    expect(session.commitEdit()).toBe(true);
    for (let i = 0; i < 50 && session.editing().status === 'committing'; i++) await sleep(10);
    expect(session.editing()).toMatchObject({
      status: 'active',
      draftText: [{ runs: [{ text: 'Local rich draft', bold: true }] }],
      remoteConflictText: 'CLI edit',
      saveError: 'Temporary write failure',
    });

    // Retry succeeds and settles to idle
    expect(session.commitEdit()).toBe(true);
    for (let i = 0; i < 50 && session.editing().status !== 'idle'; i++) await sleep(10);
    expect(session.editing()).toEqual({ status: 'idle' });
    expect(serverBoard.elements.s1).toMatchObject({
      text: [{ runs: [{ text: 'Local rich draft', bold: true }] }],
    });
  });

  it('exposes external changes without own echoes, dismisses them, and discards them on disconnect', async () => {
    let serverBoard: BoardDocument = applyOperations(createBoardDocument({ title: 'Notice' }), [
      { op: 'upsert', element: { id: 'a', type: 'sticky', text: 'A' } },
      { op: 'upsert', element: { id: 'b', type: 'sticky', text: 'B' } },
    ]).board;
    let posts = 0;
    const { sockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'POST') {
        posts++;
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const body = JSON.parse(rawBody) as { operations: BoardOperation[] };
        const previousBoard = serverBoard;
        const applied = applyOperations(serverBoard, body.operations);
        serverBoard = applied.board;
        const mutationId = readMutationHeader(init);
        sockets[0]?.onmessage?.({
          data: JSON.stringify({
            type: 'board:updated',
            board: serverBoard,
            mutationId,
            previousBoard,
          }),
        });
        return new Response(JSON.stringify({ ...applied, previousBoard }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), { status: 200 });
    });
    const external = (ops: BoardOperation[]) => {
      serverBoard = applyOperations(serverBoard, ops).board;
      sockets[0]?.onmessage?.({
        data: JSON.stringify({ type: 'board:updated', board: serverBoard }),
      });
      flush();
    };

    let dispose!: () => void;
    const session = createRoot((d) => {
      dispose = d;
      return createSession(serverBoard.id);
    });
    onTestFinished(() => dispose());
    flush();
    sockets[0]?.onopen?.();
    flush();
    for (let i = 0; i < 50 && !session.board(); i++) await sleep(10);
    await sleep(20);
    expect(session.externalChanges()).toBeUndefined();

    external([{ op: 'upsert', element: { id: 'far', type: 'sticky', text: 'Agent', x: 9000 } }]);
    expect(session.externalChanges()).toEqual({ ids: ['far'], deleted: 0 });

    session.commit([{ op: 'update', id: 'a', patch: { text: 'Mine' } }]);
    for (let i = 0; i < 50 && posts < 1; i++) await sleep(5);
    await sleep(20);
    expect(session.board()?.elements.a).toMatchObject({ text: 'Mine' });
    expect(session.externalChanges()).toEqual({ ids: ['far'], deleted: 0 });

    session.dismissChanges();
    expect(session.externalChanges()).toBeUndefined();

    external([{ op: 'delete', id: 'b' }]);
    expect(session.externalChanges()).toEqual({ ids: [], deleted: 1 });

    sockets[0]?.onclose?.();
    flush();
    expect(session.online()).toBe(false);
    expect(session.externalChanges()).toBeUndefined();
  });
});
