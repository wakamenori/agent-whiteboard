import { createSignal, flush as flushSignals, onSettled } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  ApplyOperationsResponseSchema,
  BoardStateResponseSchema,
  UpdateBoardResponseSchema,
  type RichText,
} from '../../shared';
import { api, createReconnectingSocket, errorMessage, isNotFoundError, navigate } from '../ui/api';
import type { EditingSurface } from './state/editing';
import * as Sync from './state/sync';

export type { ActiveEditingState, EditingSessionState, EditingSurface } from './state/editing';

type SessionOptions = { live?: boolean; recover?: (value: string) => void };
type Driver = {
  recover: SessionOptions['recover'];
  url: string;
  live: boolean;
  sync: () => Sync.SyncState;
  apply: (next: Sync.SyncState, pruned?: string[]) => void;
  setError: (msg: string) => void;
};

function sendWriteRequest(url: string, { mutationId, change }: Sync.PreparedWrite) {
  const headers = { 'X-WB-Mutation-Id': mutationId };
  return Array.isArray(change)
    ? api(
        `${url}/operations`,
        ApplyOperationsResponseSchema,
        'POST',
        { operations: change },
        headers,
      )
    : api(url, UpdateBoardResponseSchema, 'PATCH', change, headers);
}

async function executeRefreshLoop(d: Driver, token: number): Promise<void> {
  try {
    const state = await api(d.url, BoardStateResponseSchema);
    const wasUnloaded = d.sync().displayed === undefined;
    const done = Sync.completeRefresh(d.sync(), token, state.board, state.selectedIds);
    d.apply(done.state, done.prunedSelection);
    if (wasUnloaded && done.accepted) d.setError('');
    if (done.nextFetchToken !== undefined) await executeRefreshLoop(d, done.nextFetchToken);
  } catch (err) {
    const failed = Sync.failRefresh(d.sync(), token, isNotFoundError(err));
    d.apply(failed.state);
    if (failed.deleted && d.live) return navigate('/');
    if (!failed.stale) d.setError(errorMessage(err));
    if (failed.nextFetchToken === undefined) return;
    if (failed.retryDelayMs)
      await new Promise<void>((r) => window.setTimeout(r, failed.retryDelayMs));
    if (d.sync().refreshPhase !== 'closed') await executeRefreshLoop(d, d.sync().generation);
  }
}

function runRefresh(d: Driver): Promise<void> {
  const start = Sync.beginRefresh(d.sync());
  d.apply(start.state);
  return start.fetchToken !== undefined
    ? executeRefreshLoop(d, start.fetchToken)
    : Promise.resolve();
}

async function runWritePump(d: Driver): Promise<void> {
  for (;;) {
    const prep = Sync.prepareNextWrite(d.sync(), nanoid(10));
    d.apply(prep.state, prep.prunedSelection);
    if (!prep.request) break;
    try {
      const res = await sendWriteRequest(d.url, prep.request);
      const out = Sync.applyWriteSuccess(d.sync(), prep.request.mutationId, res);
      d.apply(out.state, out.prunedSelection);
    } catch (err) {
      for (const text of Sync.unsavedText(d.sync())) d.recover?.(text);
      d.setError(errorMessage(err));
      d.apply(Sync.applyWriteFailure(d.sync(), errorMessage(err)));
      await runRefresh(d);
    }
  }
  if (Sync.needsPostDrainRefresh(d.sync())) void runRefresh(d);
}

function bindMutations(d: Driver) {
  const finish = (out: {
    ok?: boolean;
    state: Sync.SyncState;
    prunedSelection?: string[];
    error?: string;
    wrote?: boolean;
  }) => {
    if (out.error) d.setError(out.error);
    d.apply(out.state, out.prunedSelection);
    if (out.wrote !== false && out.ok !== false) void runWritePump(d);
    return out.ok ?? true;
  };
  const commit = (change: Sync.Change, record = true): boolean => {
    const ids = Sync.assignChangeIds(change, nanoid);
    return finish(Sync.enqueueCommit(d.sync(), ids, record ? nanoid(8) : undefined));
  };
  return {
    commit,
    travel: (redo = false) => void finish(Sync.enqueueTravel(d.sync(), redo)),
    rename: (title: string, project: string) => {
      const patch = Sync.computeRenamePatch(d.sync(), title, project);
      if (patch) commit(patch);
    },
    startEdit: (id: string, s: EditingSurface) =>
      finish(Sync.startEditingInSync(d.sync(), id, s, nanoid(8))),
    updateEditDraft: (draft: RichText) => d.apply(Sync.updateEditingDraftInSync(d.sync(), draft)),
    commitEdit: () => finish(Sync.commitEditingInSync(d.sync(), nanoid(8))),
    acceptRemoteEdit: () => d.apply(Sync.acceptRemoteEditingInSync(d.sync())),
    cancelEdit: () => d.apply(Sync.cancelEditingInSync(d.sync())),
  };
}

function createBoardSocket(id: string, d: Driver, onFocus: () => void) {
  return createReconnectingSocket(
    () => {
      d.apply(Sync.applyWsOpen(d.sync()));
      onFocus();
      void runRefresh(d);
    },
    (ev) => {
      const out = Sync.applyWsRawFrame(id, d.sync(), ev.data);
      if (out?.deleted) navigate('/');
      else if (out) d.apply(out.state, out.prunedSelection);
    },
    () => d.apply(Sync.applyWsDisconnect(d.sync())),
  );
}

function mountLifecycle(
  d: Driver,
  ws: ReturnType<typeof createReconnectingSocket>,
  focus: () => void,
  setSettled: (v: boolean) => void,
) {
  const runSettled = (fn: () => void) => {
    setSettled(true);
    try {
      fn();
    } finally {
      setSettled(false);
    }
  };
  onSettled(() => {
    runSettled(() => {
      void runRefresh(d);
      if (!d.live) return;
      ws.open();
      window.addEventListener('focus', focus);
    });
    return () =>
      runSettled(() => {
        d.apply(Sync.closeSync(d.sync()));
        if (!d.live) return;
        ws.dispose();
        window.removeEventListener('focus', focus);
      });
  });
}

export function createSession(id: string, { live = true, recover }: SessionOptions = {}) {
  let current = Sync.createSyncState();
  let inSettled = false;
  const [sync, setSync] = createSignal(current);
  const [error, setError] = createSignal('');
  const sendSelection = (ids: string[]) =>
    live && ws.send({ type: 'selection', boardId: id, selectedIds: ids });
  const apply = (next: Sync.SyncState, pruned?: string[]) => {
    current = pruned && sendSelection(pruned) ? Sync.markSelectionSynced(next) : next;
    setSync(current);
    if (!inSettled) flushSignals();
  };
  const driver: Driver = {
    recover,
    url: '/api/boards/' + id,
    live,
    sync: () => current,
    apply,
    setError,
  };
  const select = (ids: string[]) => apply(Sync.setLocalSelection(current, ids, sendSelection(ids)));
  const focus = () => {
    ws.send({ type: 'subscribe', boardId: id });
    ws.send({ type: 'focus', boardId: id });
    if (current.selectionDirty) select(current.selection);
  };
  const ws = createBoardSocket(id, driver, focus);
  mountLifecycle(driver, ws, focus, (v) => {
    inSettled = v;
  });
  return {
    board: () => sync().displayed,
    selection: () => sync().selection,
    select,
    online: () => sync().online,
    error,
    setError,
    editing: () => sync().editing,
    canUndo: () => sync().past.length > 0,
    canRedo: () => sync().future.length > 0,
    externalChanges: () => Sync.summarizeExternalChanges(sync()),
    dismissChanges: () => apply(Sync.discardExternal(current)),
    ...bindMutations(driver),
  };
}

export type Session = ReturnType<typeof createSession>;
