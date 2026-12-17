import { createSignal, flush as flushSignals, onSettled } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  ApplyOperationsResponseSchema,
  BoardStateResponseSchema,
  UpdateBoardResponseSchema,
  type WsClientMessage,
} from '../../shared';
import { api, errorMessage, isNotFoundError, navigate } from '../ui/api';
import * as Sync from './sync';

type Driver = {
  url: string;
  sync: () => Sync.SyncState;
  apply: (next: Sync.SyncState, pruned?: string[]) => void;
  fail: (err: unknown) => void;
  clearError: () => void;
};

function sendWriteRequest(url: string, { mutationId, change }: Sync.PreparedWrite) {
  const headers = { 'X-WB-Mutation-Id': mutationId };
  return Array.isArray(change)
    ? api(
        url + '/operations',
        ApplyOperationsResponseSchema,
        'POST',
        { operations: change },
        headers,
      )
    : api(url, UpdateBoardResponseSchema, 'PATCH', change, headers);
}

function createReconnectingSocket(
  onOpen: () => void,
  onMessage: (ev: MessageEvent) => void,
  onDisconnect: () => void,
) {
  let socket: WebSocket | undefined;
  let timer = 0;
  let retry = 500;
  const open = () => {
    socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    );
    socket.onopen = () => {
      retry = 500;
      onOpen();
    };
    socket.onmessage = onMessage;
    socket.onclose = () => {
      onDisconnect();
      if (retry < 0) return;
      timer = window.setTimeout(open, retry);
      retry = Math.min(retry * 2, 15000);
    };
  };
  return {
    open,
    send: (msg: WsClientMessage) =>
      socket?.readyState === WebSocket.OPEN ? (socket.send(JSON.stringify(msg)), true) : false,
    dispose: () => {
      retry = -1;
      window.clearTimeout(timer);
      socket?.close();
    },
  };
}

async function executeRefreshLoop(d: Driver, token: number): Promise<void> {
  try {
    const state = await api(d.url, BoardStateResponseSchema);
    const wasUnloaded = d.sync().displayed === undefined;
    const done = Sync.completeRefresh(d.sync(), token, state.board, state.selectedIds);
    d.apply(done.state, done.prunedSelection);
    if (wasUnloaded && done.accepted) d.clearError();
    if (done.nextFetchToken !== undefined) await executeRefreshLoop(d, done.nextFetchToken);
  } catch (err) {
    const failed = Sync.failRefresh(d.sync(), token, isNotFoundError(err));
    d.apply(failed.state);
    if (failed.deleted) return navigate('/');
    if (!failed.stale) d.fail(err);
    if (failed.nextFetchToken === undefined) return;
    if (failed.retryDelayMs) {
      await new Promise<void>((r) => window.setTimeout(r, failed.retryDelayMs));
    }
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
      d.fail(err);
      d.apply(Sync.applyWriteFailure(d.sync()));
      await runRefresh(d);
    }
  }
  if (Sync.needsPostDrainRefresh(d.sync())) void runRefresh(d);
}

function bindMutations(d: Driver, setError: (msg: string) => void) {
  const commit = (change: Sync.Change, record = true): boolean => {
    const out = Sync.enqueueCommit(
      d.sync(),
      Sync.assignChangeIds(change, (n) => nanoid(n)),
      record ? nanoid(8) : undefined,
    );
    if (!out.ok) {
      setError(out.error);
      return false;
    }
    d.apply(out.state, out.prunedSelection);
    void runWritePump(d);
    return true;
  };
  return {
    commit,
    travel: (redo = false) => {
      const out = Sync.enqueueTravel(d.sync(), redo);
      if (out.error) setError(out.error);
      d.apply(out.state, out.prunedSelection);
      void runWritePump(d);
    },
    rename: (title: string, project: string) => {
      const patch = Sync.computeRenamePatch(d.sync(), title, project);
      if (patch) commit(patch);
    },
  };
}

function mountSession(setSettled: (active: boolean) => void, start: () => void, stop: () => void) {
  const wrap = (fn: () => void) => {
    setSettled(true);
    try {
      fn();
    } finally {
      setSettled(false);
    }
  };
  onSettled(() => {
    wrap(start);
    return () => wrap(stop);
  });
}

export function createSession(id: string) {
  let current = Sync.createSyncState();
  let inSettled = false;
  const [sync, setSync] = createSignal(current);
  const [error, setError] = createSignal('');

  const sendSelection = (selectedIds: string[]) =>
    ws.send({ type: 'selection', boardId: id, selectedIds });
  const apply = (next: Sync.SyncState, pruned?: string[]) => {
    current = pruned && sendSelection(pruned) ? Sync.markSelectionSynced(next) : next;
    setSync(current);
    if (!inSettled) flushSignals();
  };
  const driver: Driver = {
    url: '/api/boards/' + id,
    sync: () => current,
    apply,
    fail: (e) => setError(errorMessage(e)),
    clearError: () => setError(''),
  };
  const select = (ids: string[]) => apply(Sync.setLocalSelection(current, ids, sendSelection(ids)));
  const focus = () => {
    ws.send({ type: 'subscribe', boardId: id });
    ws.send({ type: 'focus', boardId: id });
    if (current.selectionDirty) select(current.selection);
  };
  const ws = createReconnectingSocket(
    () => {
      apply(Sync.applyWsOpen(current));
      focus();
      void runRefresh(driver);
    },
    (ev) => {
      const out = Sync.applyWsRawFrame(id, current, ev.data);
      if (out?.deleted) navigate('/');
      else if (out) apply(out.state, out.prunedSelection);
    },
    () => apply(Sync.applyWsDisconnect(current)),
  );

  mountSession(
    (active) => {
      inSettled = active;
    },
    () => {
      void runRefresh(driver);
      ws.open();
      window.addEventListener('focus', focus);
    },
    () => {
      apply(Sync.closeSync(current));
      ws.dispose();
      window.removeEventListener('focus', focus);
    },
  );

  return {
    board: () => sync().displayed,
    selection: () => sync().selection,
    select,
    online: () => sync().online,
    error,
    setError,
    canUndo: () => sync().past.length > 0,
    canRedo: () => sync().future.length > 0,
    ...bindMutations(driver, setError),
  };
}

export type Session = ReturnType<typeof createSession>;
