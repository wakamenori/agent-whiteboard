import { getBoardRevision, WsServerMessageSchema, type BoardDocument } from '../../../shared';
import { cancelEditing } from './editing';
import { applyChangeToDoc, projectPending, type PendingItem } from './syncChange';
import {
  applyRemoteSelection,
  createSyncState,
  replaceEntry,
  withDisplayed,
  type SyncState,
  type WsBoardUpdateInput,
} from './syncCore';
import {
  discardExternal,
  newerThan,
  noteExternal,
  resumeExternal,
  suspendExternal,
} from './syncExternal';
import { deepEqual } from './undo';

function isResetRelativeTo(incoming: BoardDocument, baseline: BoardDocument | undefined): boolean {
  if (!baseline) return false;
  const rev = getBoardRevision(incoming);
  const baseRev = getBoardRevision(baseline);
  return rev < baseRev || (rev === baseRev && !deepEqual(incoming, baseline));
}

function rebaseHeadEntry(state: SyncState, head: PendingItem, baseDoc: BoardDocument): SyncState {
  if (head.kind !== 'commit' || !head.entryId) return state;
  const existing = state.entries.get(head.entryId);
  if (!existing) return state;
  try {
    return replaceEntry(state, {
      ...existing,
      before: baseDoc,
      after: applyChangeToDoc(baseDoc, head.change),
    });
  } catch {
    return state;
  }
}

function applyOwnWsEcho(
  state: SyncState,
  head: PendingItem,
  message: WsBoardUpdateInput,
): SyncState {
  const echoedHead: PendingItem = { ...head, echoed: true };
  const withHead: SyncState = { ...state, pending: [echoedHead, ...state.pending.slice(1)] };
  if (head.kind !== 'commit' || !head.entryId) return withHead;
  const existing = withHead.entries.get(head.entryId);
  if (!existing) return withHead;
  return replaceEntry(withHead, {
    ...existing,
    before: message.previousBoard ?? existing.before,
    after: message.board,
  });
}

function reconcileWsHead(
  state: SyncState,
  message: WsBoardUpdateInput,
  isReset: boolean,
  rev: number,
): SyncState {
  const head = state.pending[0];
  if (!head || !head.dispatched || head.echoed) return state;
  if (head.mutationId !== undefined && message.mutationId === head.mutationId) {
    return applyOwnWsEcho(state, head, message);
  }
  if (!head.disconnected && (isReset || !state.server || rev > getBoardRevision(state.server))) {
    return rebaseHeadEntry(state, head, message.board);
  }
  return state;
}

function externalSuccessor(
  state: SyncState,
  message: WsBoardUpdateInput,
): BoardDocument | undefined {
  const { mutationId } = message;
  const own =
    mutationId !== undefined &&
    (state.completedMutations.includes(mutationId) || state.pending[0]?.mutationId === mutationId);
  return own ? newerThan(message.previousBoard, state.lastWsBoard) : message.board;
}

export function applyWsBoardUpdate(
  state: SyncState,
  message: WsBoardUpdateInput,
): { state: SyncState; prunedSelection?: string[] } {
  const alreadyCompleted = Boolean(
    message.mutationId && state.completedMutations.includes(message.mutationId),
  );
  const rev = getBoardRevision(message.board);
  const isReset = isResetRelativeTo(message.board, state.lastWsBoard ?? state.server);
  const working = alreadyCompleted ? state : reconcileWsHead(state, message, isReset, rev);
  const advanceWs = isReset || !working.lastWsBoard || rev > getBoardRevision(working.lastWsBoard);
  const advanceServer = isReset || !working.server || rev >= getBoardRevision(working.server);
  const server = advanceServer ? message.board : working.server;
  const updated: SyncState = {
    ...working,
    lastWsBoard: advanceWs ? message.board : working.lastWsBoard,
    server,
    serverUpdatedSinceDisconnect: true,
    generation: working.generation + 1,
  };
  const targetDoc =
    server && updated.pending.length > 0 ? projectPending(updated, server).doc : server;
  const next = withDisplayed(updated, targetDoc ?? updated.displayed);
  const successor = advanceWs ? externalSuccessor(state, message) : undefined;
  const tracked = isReset
    ? discardExternal(next.state)
    : noteExternal(next.state, state.lastWsBoard, successor);
  return { ...next, state: tracked };
}

export function applyWsOpen(state: SyncState): SyncState {
  return state.refreshPhase === 'closed' ? state : { ...state, online: true };
}

export function applyWsDisconnect(state: SyncState): SyncState {
  const head = state.pending[0];
  const pending =
    head?.dispatched && !head.disconnected
      ? [{ ...head, disconnected: true }, ...state.pending.slice(1)]
      : state.pending;
  return suspendExternal({
    ...state,
    pending,
    online: false,
    needsResync: true,
    serverUpdatedSinceDisconnect: false,
    generation: state.generation + 1,
  });
}

export function closeSync(state: SyncState): SyncState {
  return {
    ...state,
    online: false,
    refreshPhase: 'closed',
    editing: cancelEditing(),
    editingCommitEntryId: undefined,
  };
}

export function needsPostDrainRefresh(state: SyncState, isOnline: boolean = state.online): boolean {
  return isOnline && state.needsResync && state.pending.length === 0;
}

export function applyRefreshState(
  state: SyncState,
  token: number,
  board: BoardDocument,
  selectedIds: readonly string[],
): { state: SyncState; accepted: boolean; prunedSelection?: string[] } {
  const firstLoad = state.displayed === undefined;
  const selection = firstLoad && !state.selectionDirty ? [...selectedIds] : [...state.selection];
  const canAccept = !state.server || (token === state.generation && state.pending.length === 0);
  if (!canAccept) {
    return { state: { ...state, selection }, accepted: false };
  }
  const updated: SyncState = resumeExternal({
    ...state,
    selection,
    server: board,
    lastWsBoard: board,
    needsResync: false,
    serverUpdatedSinceDisconnect: true,
    generation: state.generation + 1,
  });
  const targetDoc = updated.pending.length > 0 ? projectPending(updated, board).doc : board;
  const next = withDisplayed(updated, targetDoc);
  return { ...next, accepted: true };
}

export function beginRefresh(state: SyncState): { state: SyncState; fetchToken?: number } {
  if (state.refreshPhase === 'closed') return { state };
  if (state.refreshPhase !== 'idle') {
    return { state: { ...state, refreshPhase: 'queued' } };
  }
  return { state: { ...state, refreshPhase: 'busy' }, fetchToken: state.generation };
}

export function completeRefresh(
  state: SyncState,
  token: number,
  board: BoardDocument,
  selectedIds: readonly string[],
): {
  state: SyncState;
  accepted: boolean;
  prunedSelection?: string[];
  nextFetchToken?: number;
} {
  if (state.refreshPhase === 'closed') return { state, accepted: false };
  const wasQueued = state.refreshPhase === 'queued';
  const applied = applyRefreshState(state, token, board, selectedIds);
  if (wasQueued || needsPostDrainRefresh(applied.state)) {
    const busy: SyncState = { ...applied.state, refreshPhase: 'busy' };
    return { ...applied, state: busy, nextFetchToken: busy.generation };
  }
  return { ...applied, state: { ...applied.state, refreshPhase: 'idle' } };
}

export function failRefresh(
  state: SyncState,
  token: number,
  notFound = false,
): {
  state: SyncState;
  deleted?: boolean;
  stale?: boolean;
  nextFetchToken?: number;
  retryDelayMs?: number;
} {
  if (state.refreshPhase === 'closed') return { state };
  if (notFound) {
    if (
      state.refreshPhase !== 'queued' &&
      token === state.generation &&
      state.pending.length === 0
    ) {
      const wasLoaded = state.displayed !== undefined || state.server !== undefined;
      if (wasLoaded) {
        return { state: { ...createSyncState(), online: state.online }, deleted: true };
      }
      return { state: { ...state, refreshPhase: 'idle', needsResync: false } };
    }
    if (state.refreshPhase === 'queued' || needsPostDrainRefresh(state)) {
      const busy: SyncState = { ...state, refreshPhase: 'busy' };
      return { state: busy, stale: true, nextFetchToken: busy.generation, retryDelayMs: 0 };
    }
    return { state: { ...state, refreshPhase: 'idle' }, stale: true };
  }
  if (state.refreshPhase === 'queued') {
    const busy: SyncState = { ...state, refreshPhase: 'busy' };
    return { state: busy, nextFetchToken: busy.generation, retryDelayMs: 0 };
  }
  if (needsPostDrainRefresh(state)) {
    const busy: SyncState = { ...state, refreshPhase: 'busy' };
    return { state: busy, nextFetchToken: busy.generation, retryDelayMs: 250 };
  }
  return { state: { ...state, refreshPhase: 'idle' } };
}

export function applyWsRawFrame(
  boardId: string,
  state: SyncState,
  rawData: unknown,
): { state: SyncState; prunedSelection?: string[]; deleted?: boolean } | null {
  if (typeof rawData !== 'string') return null;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawData);
  } catch {
    return null;
  }
  const parsed = WsServerMessageSchema.safeParse(parsedJson);
  if (!parsed.success) return null;
  const message = parsed.data;
  if (message.type === 'board:updated') {
    return message.board.id === boardId ? applyWsBoardUpdate(state, message) : null;
  }
  if (message.boardId !== boardId) return null;
  if (message.type === 'board:deleted') return { state, deleted: true };
  return { state: applyRemoteSelection(state, message.selectedIds) };
}
