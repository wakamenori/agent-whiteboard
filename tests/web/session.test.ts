import { setTimeout as sleep } from 'node:timers/promises';
import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  applyOperations,
  BoardOperationSchema,
  createBoardDocument,
  type BoardDocument,
  type BoardOperation,
} from '../../src/shared';
import { editKey } from '../../src/web/editKey';
import { createSession, restore } from '../../src/web/session';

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

describe('createSession and editKey Solid 2.0 runtime behavior', () => {
  it('flushes selection and optimistic commits synchronously without shadowing drainPending or duplicating requests', async () => {
    let serverBoard: BoardDocument = createBoardDocument({ title: 'Live Session' });
    let postCount = 0;
    const origFetch = globalThis.fetch;
    const origWebSocket = globalThis.WebSocket;

    class StubSocket {
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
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
      fetch: async (_input: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'POST') {
          postCount++;
          const rawBody = typeof init.body === 'string' ? init.body : '{}';
          const body = JSON.parse(rawBody) as { operations: BoardOperation[] };
          serverBoard = applyOperations(serverBoard, body.operations).board;
          return new Response(JSON.stringify({ board: serverBoard }), { status: 200 });
        }
        return new Response(JSON.stringify({ board: serverBoard, selectedIds: [] }), {
          status: 200,
        });
      },
    });
    onTestFinished(() => {
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWebSocket;
      Reflect.deleteProperty(globalThis, 'location');
      Reflect.deleteProperty(globalThis, 'window');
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
    // Must be synchronously visible in the same frame for Canvas insert/drag/layout handlers.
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
      } as unknown as KeyboardEvent,
      () => writeDraft(undefined),
    );
    expect(prevented).toBe(true);
    expect(readDraft()).toBeUndefined();
    expect(saved).toEqual([]);
  });
});
