import {
  applyBoardMetaPatch,
  applyOperations,
  getBoardRevision,
  getElement,
  WsServerMessageSchema,
  type BoardDocument,
  type BoardOperation,
  type UpdateBoardMetaInput,
} from '../../shared';
import { deepEqual, metadataDiff, restore } from './undo';

export type Change = BoardOperation[] | UpdateBoardMetaInput;
export type RefreshPhase = 'idle' | 'busy' | 'queued' | 'closed';

export interface HistoryEntry {
  readonly id: string;
  readonly before: BoardDocument;
  readonly after: BoardDocument;
  readonly metadata: boolean;
}

export interface PendingCommitItem {
  readonly kind: 'commit';
  readonly change: Change;
  readonly entryId?: string;
  readonly mutationId?: string;
  readonly dispatched?: boolean;
  readonly echoed?: boolean;
  readonly disconnected?: boolean;
}

export interface PendingTravelItem {
  readonly kind: 'travel';
  readonly entryId: string;
  readonly redo: boolean;
  readonly dispatchedChange?: Change;
  readonly mutationId?: string;
  readonly dispatched?: boolean;
  readonly echoed?: boolean;
  readonly disconnected?: boolean;
}

export type PendingItem = PendingCommitItem | PendingTravelItem;

export interface SyncState {
  readonly server?: BoardDocument;
  readonly lastWsBoard?: BoardDocument;
  readonly displayed?: BoardDocument;
  readonly selection: string[];
  readonly selectionDirty: boolean;
  readonly past: readonly HistoryEntry[];
  readonly future: readonly HistoryEntry[];
  readonly entries: ReadonlyMap<string, HistoryEntry>;
  readonly pending: readonly PendingItem[];
  readonly completedMutations: readonly string[];
  readonly generation: number;
  readonly online: boolean;
  readonly refreshPhase: RefreshPhase;
  readonly needsResync: boolean;
  readonly serverUpdatedSinceDisconnect: boolean;
}

export interface PreparedWrite {
  readonly mutationId: string;
  readonly change: Change;
}

export interface WsBoardUpdateInput {
  readonly board: BoardDocument;
  readonly mutationId?: string;
  readonly previousBoard?: BoardDocument;
}

export interface WriteSuccessInput {
  readonly board: BoardDocument;
  readonly previousBoard?: BoardDocument;
}

const MAX_HISTORY_ENTRIES = 100;
const MAX_COMPLETED_MUTATIONS = 32;

export function createSyncState(): SyncState {
  return {
    selection: [],
    selectionDirty: false,
    past: [],
    future: [],
    entries: new Map(),
    pending: [],
    completedMutations: [],
    generation: 0,
    online: false,
    refreshPhase: 'idle',
    needsResync: false,
    serverUpdatedSinceDisconnect: false,
  };
}

export function isEmptyChange(change: Change): boolean {
  return Array.isArray(change) ? change.length === 0 : Object.keys(change).length === 0;
}

export function applyChangeToDoc(doc: BoardDocument, change: Change): BoardDocument {
  if (isEmptyChange(change)) return doc;
  return Array.isArray(change)
    ? applyOperations(doc, change, doc.updatedAt).board
    : applyBoardMetaPatch(doc, change, doc.updatedAt);
}

export function assignChangeIds(change: Change, nextId: (size: number) => string): Change {
  if (!Array.isArray(change)) return change;
  return change.map((op) => {
    if (op.op === 'upsert' && !op.element.id) {
      return { ...op, element: { ...op.element, id: `${op.element.type}_${nextId(10)}` } };
    }
    if (op.op === 'defineProperty' && !op.property.id) {
      return { ...op, property: { ...op.property, id: 'prop_' + nextId(8) } };
    }
    if (op.op === 'defineLabel' && !op.label.id) {
      return { ...op, label: { ...op.label, id: 'lbl_' + nextId(8) } };
    }
    return op;
  });
}

function resolveItemChange(
  item: PendingItem,
  base: BoardDocument,
  lookup: ReadonlyMap<string, HistoryEntry>,
): Change {
  if (item.kind === 'commit') return item.change;
  if (item.dispatchedChange !== undefined) return item.dispatchedChange;
  const entry = lookup.get(item.entryId);
  if (!entry) return [];
  const destination = item.redo ? entry.after : entry.before;
  const origin = item.redo ? entry.before : entry.after;
  return entry.metadata
    ? metadataDiff(origin, destination, base)
    : restore(origin, destination, base);
}

export function projectPending(
  state: Pick<SyncState, 'pending' | 'entries'>,
  base: BoardDocument,
): { doc: BoardDocument; entries: Map<string, HistoryEntry> } {
  let acc = base;
  const simulated = new Map(state.entries);
  for (const item of state.pending) {
    if (item.echoed) continue;
    try {
      const change = resolveItemChange(item, acc, simulated);
      const next = applyChangeToDoc(acc, change);
      if (item.kind === 'commit' && item.entryId) {
        const existing = simulated.get(item.entryId);
        if (existing) simulated.set(item.entryId, { ...existing, before: acc, after: next });
      }
      acc = next;
    } catch {
      // Keep `acc` intact if a concurrent server update invalidated a queued optimistic op.
    }
  }
  return { doc: acc, entries: simulated };
}

function currentProjectedBoard(state: SyncState): BoardDocument | undefined {
  return state.server ? projectPending(state, state.server).doc : state.displayed;
}

function replaceEntry(state: SyncState, updated: HistoryEntry): SyncState {
  const entries = new Map(state.entries);
  entries.set(updated.id, updated);
  const swap = (list: readonly HistoryEntry[]) =>
    list.map((e) => (e.id === updated.id ? updated : e));
  return { ...state, entries, past: swap(state.past), future: swap(state.future) };
}

function pruneEntries(state: SyncState): SyncState {
  const active = new Set<string>();
  for (const e of state.past) active.add(e.id);
  for (const e of state.future) active.add(e.id);
  for (const item of state.pending) {
    if (item.entryId) active.add(item.entryId);
  }
  const entries = new Map<string, HistoryEntry>();
  for (const [key, value] of state.entries) {
    if (active.has(key)) entries.set(key, value);
  }
  return { ...state, entries };
}

function withDisplayed(
  state: SyncState,
  doc: BoardDocument | undefined,
): { state: SyncState; prunedSelection?: string[] } {
  if (!doc) return { state: { ...state, displayed: undefined } };
  const kept = state.selection.filter((key) => getElement(doc.elements, key) !== undefined);
  if (kept.length !== state.selection.length) {
    return {
      state: { ...state, displayed: doc, selection: kept, selectionDirty: true },
      prunedSelection: kept,
    };
  }
  return { state: { ...state, displayed: doc } };
}

export function setLocalSelection(
  state: SyncState,
  ids: readonly string[],
  sentOverWs: boolean,
): SyncState {
  return { ...state, selection: [...ids], selectionDirty: !sentOverWs };
}

export function applyRemoteSelection(state: SyncState, selectedIds: readonly string[]): SyncState {
  if (state.selectionDirty) return state;
  return { ...state, selection: [...selectedIds] };
}

export function markSelectionSynced(state: SyncState): SyncState {
  return state.selectionDirty ? { ...state, selectionDirty: false } : state;
}

export function enqueueCommit(
  state: SyncState,
  change: Change,
  entryId?: string,
):
  | { ok: true; state: SyncState; prunedSelection?: string[] }
  | { ok: false; state: SyncState; error: string } {
  const before = currentProjectedBoard(state);
  if (!before) return { ok: false, state, error: 'Board is not loaded yet' };
  try {
    const after = applyChangeToDoc(before, change);
    let entries = state.entries;
    let past = state.past;
    let future = state.future;
    if (entryId !== undefined) {
      const entry: HistoryEntry = { id: entryId, before, after, metadata: !Array.isArray(change) };
      const mutable = new Map(state.entries);
      mutable.set(entry.id, entry);
      entries = mutable;
      past = [...state.past.slice(-(MAX_HISTORY_ENTRIES - 1)), entry];
      future = [];
    }
    const pending: PendingItem[] = [...state.pending, { kind: 'commit', change, entryId }];
    const next = withDisplayed(
      { ...state, entries, past, future, pending, generation: state.generation + 1 },
      after,
    );
    return { ok: true, ...next };
  } catch (err) {
    return { ok: false, state, error: err instanceof Error ? err.message : String(err) };
  }
}

export function enqueueTravel(
  state: SyncState,
  redo: boolean,
): { state: SyncState; prunedSelection?: string[]; error?: string } {
  const stack = redo ? state.future : state.past;
  const tail = stack.at(-1);
  if (!tail) return { state };
  const baseDoc = state.server ?? state.displayed;
  if (!baseDoc) return { state };
  const entry = state.entries.get(tail.id) ?? tail;
  const entriesWithTail = new Map(state.entries);
  entriesWithTail.set(entry.id, entry);
  const seeded = { ...state, entries: entriesWithTail };
  const projected = state.server
    ? projectPending(seeded, state.server)
    : { doc: baseDoc, entries: entriesWithTail };
  const item: PendingTravelItem = { kind: 'travel', entryId: entry.id, redo };
  try {
    const change = resolveItemChange(item, projected.doc, projected.entries);
    const after = applyChangeToDoc(projected.doc, change);
    const shouldQueue = state.pending.length > 0 || !isEmptyChange(change);
    const pending = shouldQueue ? [...state.pending, item] : state.pending;
    const trimmed = stack.slice(0, -1);
    const updatedStacks = redo
      ? { past: [...state.past, entry], future: trimmed }
      : { past: trimmed, future: [...state.future, entry] };
    const pruned = pruneEntries({
      ...seeded,
      ...updatedStacks,
      pending,
      generation: state.generation + 1,
    });
    return withDisplayed(pruned, after);
  } catch (err) {
    return { state, error: err instanceof Error ? err.message : String(err) };
  }
}

export function computeRenamePatch(
  state: SyncState,
  title: string,
  project: string,
): UpdateBoardMetaInput | null {
  const current = currentProjectedBoard(state);
  if (!current) return null;
  const patch = metadataDiff(current, { title, project: project || null });
  return Object.keys(patch).length > 0 ? patch : null;
}

function rebaseDispatchedEntry(state: SyncState, head: PendingItem, change: Change): SyncState {
  if (head.kind !== 'commit' || !head.entryId || !state.server) return state;
  const existing = state.entries.get(head.entryId);
  if (!existing) return state;
  try {
    return replaceEntry(state, {
      ...existing,
      before: state.server,
      after: applyChangeToDoc(state.server, change),
    });
  } catch {
    return state;
  }
}

export function prepareNextWrite(
  state: SyncState,
  mutationId: string,
): { state: SyncState; request?: PreparedWrite; prunedSelection?: string[] } {
  if (state.refreshPhase === 'closed') return { state };
  const base = state.server ?? state.displayed;
  if (!base) return { state };
  let working = state;
  while (working.pending.length > 0) {
    const head = working.pending[0];
    if (!head || head.dispatched) return { state: working };
    const change = resolveItemChange(head, base, working.entries);
    if (!isEmptyChange(change)) {
      const dispatchedHead: PendingItem =
        head.kind === 'travel'
          ? { ...head, dispatched: true, mutationId, dispatchedChange: change }
          : { ...head, dispatched: true, mutationId };
      const pending = [dispatchedHead, ...working.pending.slice(1)];
      const nextState = rebaseDispatchedEntry(
        { ...working, pending, generation: working.generation + 1 },
        head,
        change,
      );
      return { state: nextState, request: { mutationId, change } };
    }
    working = pruneEntries({ ...working, pending: working.pending.slice(1) });
  }
  return working.server ? withDisplayed(working, working.server) : { state: working };
}

export function applyWriteSuccess(
  state: SyncState,
  mutationId: string,
  result: WriteSuccessInput,
): { state: SyncState; prunedSelection?: string[] } {
  const head = state.pending[0];
  if (!head || head.mutationId !== mutationId) return { state };

  let working = state;
  if (head.kind === 'commit' && head.entryId) {
    const existing = working.entries.get(head.entryId);
    if (existing) {
      working = replaceEntry(working, {
        ...existing,
        before: result.previousBoard ?? existing.before,
        after: result.board,
      });
    }
  }

  const acceptServer = head.echoed
    ? false
    : head.disconnected
      ? !working.serverUpdatedSinceDisconnect
      : true;
  const server = acceptServer ? result.board : working.server;
  const completedMutations = [
    ...working.completedMutations.slice(-(MAX_COMPLETED_MUTATIONS - 1)),
    mutationId,
  ];
  const shifted = pruneEntries({
    ...working,
    server,
    completedMutations,
    pending: working.pending.slice(1),
    generation: working.generation + 1,
  });
  const targetDoc = shifted.server
    ? shifted.pending.length > 0
      ? projectPending(shifted, shifted.server).doc
      : shifted.server
    : shifted.displayed;
  return withDisplayed(shifted, targetDoc);
}

export function applyWriteFailure(state: SyncState): SyncState {
  const remaining = state.pending.slice(1);
  const keepIds = new Set<string>();
  for (const item of remaining) {
    if (item.kind === 'commit' && item.entryId) keepIds.add(item.entryId);
  }
  return pruneEntries({
    ...state,
    pending: remaining,
    past: state.past.filter((e) => keepIds.has(e.id)),
    future: [],
    needsResync: true,
    generation: state.generation + 1,
  });
}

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
  return withDisplayed(updated, targetDoc ?? updated.displayed);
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
  return {
    ...state,
    pending,
    online: false,
    needsResync: true,
    serverUpdatedSinceDisconnect: false,
    generation: state.generation + 1,
  };
}

export function closeSync(state: SyncState): SyncState {
  return { ...state, online: false, refreshPhase: 'closed' };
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
  const updated: SyncState = {
    ...state,
    selection,
    server: board,
    lastWsBoard: board,
    needsResync: false,
    serverUpdatedSinceDisconnect: true,
    generation: state.generation + 1,
  };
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

export function failRefresh(state: SyncState): { state: SyncState; nextFetchToken?: number } {
  if (state.refreshPhase === 'closed') return { state };
  if (state.refreshPhase === 'queued') {
    const busy: SyncState = { ...state, refreshPhase: 'busy' };
    return { state: busy, nextFetchToken: busy.generation };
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
