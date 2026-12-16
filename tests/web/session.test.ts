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
import { editKey } from '../../src/web/editKey';
import { createSession, metadataDiff, restore } from '../../src/web/session';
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

  it('preserves concurrent metadata edits in metadataDiff', () => {
    const before = createBoardDocument({ title: 'Initial', project: 'proj-a' });
    const after = applyBoardMetaPatch(before, { title: 'User Title', project: 'proj-b' });
    const live = applyBoardMetaPatch(after, { title: 'Agent Title' });

    const diff = metadataDiff(
      after,
      { title: before.title, project: before.project ?? null },
      live,
    );
    expect(diff).toEqual({ project: 'proj-a' });
  });

  it('round-trips uncontested random batches and never throws or destroys concurrent third-party edits under fast-check', () => {
    fc.assert(
      fc.property(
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
            if (
              !Object.hasOwn(after.elements, id) &&
              merged.elements[id]?.type !== currentEl.type
            ) {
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
      ),
      { numRuns: 150 },
    );
  });
});

describe('createSession and editKey Solid 2.0 runtime behavior', () => {
  function installBrowserEnv(handler: (input: string, init?: RequestInit) => Promise<Response>) {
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
      send() {}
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

  it('orders incoming HTTP and WS states by monotonic revision even when updatedAt has future clock skew', async () => {
    let serverBoard: BoardDocument = {
      ...createBoardDocument({ title: 'Clock Skewed' }),
      updatedAt: '2099-01-01T00:00:00.000Z',
      revision: 5,
    };

    const { sockets } = installBrowserEnv(async (_url, init) => {
      if (init?.method === 'PATCH') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}';
        const patch = JSON.parse(rawBody) as UpdateBoardMetaInput;
        serverBoard = applyBoardMetaPatch(serverBoard, patch, '2026-12-17T00:00:00.000Z');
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
    expect(getBoardRevision(session.board()!)).toBe(5);

    session.rename('Fixed Despite 2099 Clock', '');
    for (let i = 0; i < 50 && getBoardRevision(serverBoard) < 6; i++) await sleep(10);
    await sleep(20);
    expect(session.board()?.title).toBe('Fixed Despite 2099 Clock');
    expect(getBoardRevision(session.board()!)).toBe(6);

    // Stale lower-revision WS message with far-future timestamp must be ignored
    const staleDoc: BoardDocument = {
      ...serverBoard,
      title: 'Stale Old Revision',
      updatedAt: '2150-01-01T00:00:00.000Z',
      revision: 4,
    };
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'board:updated', board: staleDoc }) });
    flush();
    expect(session.board()?.title).toBe('Fixed Despite 2099 Clock');

    // Higher-revision WS message with older timestamp must be accepted
    const newerDoc: BoardDocument = {
      ...serverBoard,
      title: 'Remote Revision 7',
      updatedAt: '2020-01-01T00:00:00.000Z',
      revision: 7,
    };
    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'board:updated', board: newerDoc }) });
    flush();
    expect(session.board()?.title).toBe('Remote Revision 7');
    expect(getBoardRevision(session.board()!)).toBe(7);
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
});
