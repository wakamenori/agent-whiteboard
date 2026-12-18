import type { BoardDocument, UpdateBoardMetaInput } from '../../../shared';
import {
  applyChangeToDoc,
  assignChangeIds,
  ensureDeterministicChangeIds,
  isEmptyChange,
  projectPending,
  resolveItemChange,
  type Change,
  type HistoryEntry,
  type PendingCommitItem,
  type PendingItem,
  type PendingTravelItem,
} from './syncChange';
import {
  applyRemoteSelection,
  createSyncState,
  markSelectionSynced,
  pruneEntries,
  replaceEntry,
  setLocalSelection,
  withDisplayed,
  type PreparedWrite,
  type RefreshPhase,
  type SyncState,
  type WriteSuccessInput,
  type WsBoardUpdateInput,
} from './syncCore';
import {
  discardExternal,
  summarizeExternalChanges,
  suspendExternal,
  type ExternalChangeSummary,
  type ExternalChanges,
} from './syncExternal';
import {
  applyRefreshState,
  applyWsBoardUpdate,
  applyWsDisconnect,
  applyWsOpen,
  applyWsRawFrame,
  beginRefresh,
  closeSync,
  completeRefresh,
  failRefresh,
  needsPostDrainRefresh,
} from './syncRemote';
import { metadataDiff } from './undo';

export { unsavedText } from './syncChange';

export {
  applyChangeToDoc,
  applyRefreshState,
  applyRemoteSelection,
  applyWsBoardUpdate,
  applyWsDisconnect,
  applyWsOpen,
  applyWsRawFrame,
  assignChangeIds,
  beginRefresh,
  closeSync,
  completeRefresh,
  createSyncState,
  discardExternal,
  ensureDeterministicChangeIds,
  failRefresh,
  isEmptyChange,
  markSelectionSynced,
  needsPostDrainRefresh,
  projectPending,
  setLocalSelection,
  summarizeExternalChanges,
  type Change,
  type ExternalChangeSummary,
  type ExternalChanges,
  type HistoryEntry,
  type PendingCommitItem,
  type PendingItem,
  type PendingTravelItem,
  type PreparedWrite,
  type RefreshPhase,
  type SyncState,
  type WriteSuccessInput,
  type WsBoardUpdateInput,
};

const MAX_HISTORY_ENTRIES = 100;
const MAX_COMPLETED_MUTATIONS = 32;

function currentProjectedBoard(state: SyncState): BoardDocument | undefined {
  return state.server ? projectPending(state, state.server).doc : state.displayed;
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
  const normalizedChange = ensureDeterministicChangeIds(before, change);
  try {
    const after = applyChangeToDoc(before, normalizedChange);
    let entries = state.entries;
    let past = state.past;
    let future = state.future;
    if (entryId !== undefined) {
      const entry: HistoryEntry = {
        id: entryId,
        before,
        after,
        metadata: !Array.isArray(normalizedChange),
      };
      const mutable = new Map(state.entries);
      mutable.set(entry.id, entry);
      entries = mutable;
      past = [...state.past.slice(-(MAX_HISTORY_ENTRIES - 1)), entry];
      future = [];
    }
    const pending: PendingItem[] = [
      ...state.pending,
      { kind: 'commit', change: normalizedChange, entryId },
    ];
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
  return suspendExternal(
    pruneEntries({
      ...state,
      pending: remaining,
      past: state.past.filter((e) => keepIds.has(e.id)),
      future: [],
      needsResync: true,
      generation: state.generation + 1,
    }),
  );
}
