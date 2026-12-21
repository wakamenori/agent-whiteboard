import { describe, expect, it } from 'vitest';
import {
  applyBoardMetaPatch,
  applyOperations,
  createBoardDocument,
  getBoardRevision,
  type BoardDocument,
  type BoardOperation,
} from '../../src/shared';
import * as Sync from '../../src/web/board/state/sync';

const AT = '2026-12-18T00:00:00.000Z';

function seedBoard(): BoardDocument {
  return applyOperations(createBoardDocument({ title: 'Ext' }, AT, 'board_ext'), [
    { op: 'upsert', element: { id: 'a', type: 'sticky', text: 'A', x: 0, y: 0 } },
    { op: 'upsert', element: { id: 'b', type: 'shape', text: 'B', x: 400, y: 0 } },
    {
      op: 'upsert',
      element: {
        id: 'c_ab',
        type: 'connector',
        start: { kind: 'box', id: 'a' },
        end: { kind: 'box', id: 'b' },
      },
    },
  ]).board;
}

function serverApply(board: BoardDocument, ops: BoardOperation[]): BoardDocument {
  return applyOperations(board, ops, AT).board;
}

function loaded(board: BoardDocument): Sync.SyncState {
  const started = Sync.beginRefresh(Sync.applyWsOpen(Sync.createSyncState()));
  return Sync.completeRefresh(started.state, started.fetchToken ?? 0, board, []).state;
}

function frame(state: Sync.SyncState, message: Sync.WsBoardUpdateInput): Sync.SyncState {
  return Sync.applyWsBoardUpdate(state, message).state;
}

function commit(state: Sync.SyncState, ops: BoardOperation[], entryId: string): Sync.SyncState {
  const out = Sync.enqueueCommit(state, ops, entryId);
  if (!out.ok) throw new Error(out.error);
  return out.state;
}

function dispatch(state: Sync.SyncState, mutationId: string) {
  const prepared = Sync.prepareNextWrite(state, mutationId);
  if (!prepared.request) throw new Error('nothing to dispatch');
  return { state: prepared.state, request: prepared.request };
}

describe('external change notice', () => {
  it('reports surviving external creations and edits, counts net deletions, and clears on dismiss', () => {
    const v1 = seedBoard();
    let st = loaded(v1);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const v2 = serverApply(v1, [
      { op: 'upsert', element: { id: 'far', type: 'sticky', text: 'Far', x: 9000, y: 9000 } },
      { op: 'update', id: 'a', patch: { text: 'A by agent' } },
    ]);
    st = frame(st, { board: v2 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['a', 'far'], deleted: 0 });

    const v3 = serverApply(v2, [
      { op: 'upsert', element: { id: 'tmp', type: 'sticky', text: 'Tmp' } },
    ]);
    const v4 = serverApply(v3, [
      { op: 'delete', id: 'tmp' },
      { op: 'delete', id: 'b' },
    ]);
    st = frame(frame(st, { board: v3 }), { board: v4 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['a', 'far'], deleted: 2 });

    st = Sync.discardExternal(st);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();
    expect(st.displayed).toEqual(v4);
  });

  it('reports only a deletion count when the external change only deleted elements', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'delete', id: 'c_ab' }]);
    expect(Sync.summarizeExternalChanges(frame(loaded(v1), { board: v2 }))).toEqual({
      ids: [],
      deleted: 1,
    });
  });

  it('ignores self echoes whether the WS echo or the HTTP response arrives first', () => {
    const v1 = seedBoard();
    const ops: BoardOperation[] = [
      { op: 'upsert', element: { id: 'mine', type: 'sticky', text: 'Mine' } },
      { op: 'update', id: 'a', patch: { x: 120 } },
    ];
    const v2 = serverApply(v1, ops);

    const echoFirst = dispatch(commit(loaded(v1), ops, 'e1'), 'm1');
    let st = frame(echoFirst.state, { board: v2, mutationId: 'm1', previousBoard: v1 });
    st = Sync.applyWriteSuccess(st, 'm1', { board: v2, previousBoard: v1 }).state;
    expect(st.displayed).toEqual(v2);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const httpFirst = dispatch(commit(loaded(v1), ops, 'e1'), 'm1');
    st = Sync.applyWriteSuccess(httpFirst.state, 'm1', { board: v2, previousBoard: v1 }).state;
    st = frame(st, { board: v2, mutationId: 'm1', previousBoard: v1 });
    expect(st.displayed).toEqual(v2);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();
  });

  it('reports an external edit exactly once when an HTTP response overtakes its WS frame', () => {
    const v1 = seedBoard();
    const external: BoardOperation[] = [{ op: 'update', id: 'b', patch: { text: 'B by agent' } }];
    const mine: BoardOperation[] = [{ op: 'update', id: 'a', patch: { text: 'A by me' } }];
    const v2 = serverApply(v1, external);
    const v3 = serverApply(v2, mine);

    const sent = dispatch(commit(loaded(v1), mine, 'e1'), 'm1');
    let st = Sync.applyWriteSuccess(sent.state, 'm1', { board: v3, previousBoard: v2 }).state;
    expect(st.displayed).toEqual(v3);

    st = frame(st, { board: v2 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b'], deleted: 0 });
    st = frame(st, { board: v3, mutationId: 'm1', previousBoard: v2 });
    st = frame(st, { board: v3 });
    expect(st.displayed).toEqual(v3);
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b'], deleted: 0 });
  });

  it('ignores delayed duplicate frames and metadata-only updates', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'update', id: 'b', patch: { y: 50 } }]);
    let st = Sync.discardExternal(frame(loaded(v1), { board: v2 }));
    st = frame(st, { board: structuredClone(v2) });
    st = frame(st, { board: applyBoardMetaPatch(v2, { title: 'Renamed' }, AT) });
    expect(st.displayed?.title).toBe('Renamed');
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();
  });

  it('keeps a concurrent local edit on screen while flagging the externally edited element', () => {
    const v1 = seedBoard();
    const mine: BoardOperation[] = [{ op: 'update', id: 'a', patch: { x: 300 } }];
    const sent = dispatch(commit(loaded(v1), mine, 'e1'), 'm1');
    const v2 = serverApply(v1, [{ op: 'update', id: 'a', patch: { text: 'A by agent' } }]);
    let st = frame(sent.state, { board: v2 });
    expect(st.displayed?.elements.a).toMatchObject({ text: 'A by agent', x: 300 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['a'], deleted: 0 });

    const v3 = serverApply(v2, mine);
    st = frame(st, { board: v3, mutationId: 'm1', previousBoard: v2 });
    st = Sync.applyWriteSuccess(st, 'm1', { board: v3, previousBoard: v2 }).state;
    expect(st.displayed).toEqual(v3);
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['a'], deleted: 0 });
  });

  it('does not attribute local deletion or local undo to the external notice and keeps agent connectors', () => {
    const v1 = seedBoard();
    const create: BoardOperation[] = [
      { op: 'upsert', element: { id: 'n1', type: 'sticky', text: 'Draft' } },
    ];
    const v2 = serverApply(v1, create);
    let st = dispatch(commit(loaded(v1), create, 'e_create'), 'm1').state;
    st = Sync.applyWriteSuccess(st, 'm1', { board: v2, previousBoard: v1 }).state;
    st = frame(st, { board: v2, mutationId: 'm1', previousBoard: v1 });

    const v3 = serverApply(v2, [
      {
        op: 'upsert',
        element: {
          id: 'c_agent',
          type: 'connector',
          start: { kind: 'box', id: 'b' },
          end: { kind: 'box', id: 'n1' },
        },
      },
      { op: 'update', id: 'b', patch: { text: 'B by agent' } },
    ]);
    st = frame(st, { board: v3 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b', 'c_agent'], deleted: 0 });

    st = Sync.enqueueTravel(st, false).state;
    expect(st.displayed?.elements.n1).toBeDefined();
    expect(st.displayed?.elements.c_agent).toBeDefined();
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b', 'c_agent'], deleted: 0 });
    st = commit(st, [{ op: 'delete', id: 'b' }], 'e_delete');
    expect(st.displayed?.elements.c_agent).toBeUndefined();
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();
  });

  it('discards the notice on disconnect and records nothing until a resync is accepted', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'update', id: 'a', patch: { text: 'A2' } }]);
    let st = frame(loaded(v1), { board: v2 });
    expect(Sync.summarizeExternalChanges(st)).toBeDefined();

    st = Sync.applyWsDisconnect(st);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    st = Sync.applyWsOpen(st);
    const refresh = Sync.beginRefresh(st);
    st = refresh.state;
    const v3 = serverApply(v2, [{ op: 'update', id: 'b', patch: { text: 'B3' } }]);
    st = frame(st, { board: v3 });
    expect(st.displayed).toEqual(v3);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const rejected = Sync.completeRefresh(st, refresh.fetchToken ?? 0, v3, []);
    expect(rejected.accepted).toBe(false);
    const accepted = Sync.completeRefresh(rejected.state, rejected.nextFetchToken ?? 0, v3, []);
    expect(accepted.accepted).toBe(true);
    st = accepted.state;
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const v4 = serverApply(v3, [{ op: 'update', id: 'a', patch: { text: 'A4' } }]);
    st = frame(st, { board: v4 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['a'], deleted: 0 });
  });

  it('discards the notice on a lower-revision reset and resumes from the reset board', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'update', id: 'a', patch: { text: 'A2' } }]);
    let st = frame(loaded(v1), { board: v2 });
    expect(Sync.summarizeExternalChanges(st)).toBeDefined();

    const restored: BoardDocument = { ...v1, revision: 2 };
    st = frame(st, { board: restored });
    expect(st.displayed).toEqual(restored);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const next = serverApply(restored, [{ op: 'update', id: 'b', patch: { text: 'B3' } }]);
    st = frame(st, { board: next });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b'], deleted: 0 });
  });

  it('never reports an own write when its HTTP response overtakes an older reset frame', () => {
    const v1 = seedBoard();
    const restored: BoardDocument = applyBoardMetaPatch(v1, { project: 'b' }, AT);
    const reset: BoardDocument = { ...restored, revision: getBoardRevision(v1) };
    const mine: BoardOperation[] = [
      { op: 'upsert', element: { id: 'mine', type: 'sticky', text: 'Mine' } },
    ];
    const v2 = serverApply(reset, mine);
    const v3 = serverApply(v2, [
      { op: 'upsert', element: { id: 'agent', type: 'sticky', text: 'Agent' } },
    ]);

    let st = dispatch(commit(loaded(v1), mine, 'e1'), 'm1').state;
    st = Sync.applyWriteSuccess(st, 'm1', { board: v2, previousBoard: reset }).state;
    st = frame(st, { board: reset });
    st = frame(st, { board: v2, mutationId: 'm1', previousBoard: reset });
    st = frame(st, { board: v3 });
    expect(st.displayed).toEqual(v3);
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['agent'], deleted: 0 });
  });

  it('starts tracking only after a resync accepted while subscribed', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'update', id: 'a', patch: { text: 'A2' } }]);
    const boot = Sync.beginRefresh(Sync.createSyncState());
    let st = Sync.completeRefresh(boot.state, boot.fetchToken ?? 0, v1, []).state;
    st = frame(Sync.applyWsOpen(st), { board: v2 });
    expect(st.displayed).toEqual(v2);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const resync = Sync.beginRefresh(st);
    st = Sync.completeRefresh(resync.state, resync.fetchToken ?? 0, v2, []).state;
    const v3 = serverApply(v2, [{ op: 'update', id: 'b', patch: { text: 'B3' } }]);
    st = frame(st, { board: v3 });
    expect(Sync.summarizeExternalChanges(st)).toEqual({ ids: ['b'], deleted: 0 });
  });

  it('discards the notice when a write fails and does not report the reverted optimistic edit', () => {
    const v1 = seedBoard();
    const v2 = serverApply(v1, [{ op: 'update', id: 'b', patch: { text: 'B2' } }]);
    let st = frame(loaded(v1), { board: v2 });
    st = dispatch(
      commit(st, [{ op: 'upsert', element: { id: 'mine', type: 'sticky', text: 'Mine' } }], 'e1'),
      'm1',
    ).state;
    st = Sync.applyWriteFailure(st);
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();

    const v3 = serverApply(v2, [{ op: 'update', id: 'a', patch: { text: 'A3' } }]);
    st = frame(st, { board: v3 });
    expect(st.displayed?.elements.mine).toBeUndefined();
    expect(Sync.summarizeExternalChanges(st)).toBeUndefined();
  });
});
