import { getElement, type BoardDocument } from '../../../shared';
import { createEditingState, reconcileEditingWithBoard, type EditingSessionState } from './editing';
import type { Change, HistoryEntry, PendingItem } from './syncChange';
import type { ExternalChanges } from './syncExternal';

export type RefreshPhase = 'idle' | 'busy' | 'queued' | 'closed';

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
  readonly external: ExternalChanges;
  readonly editing: EditingSessionState;
  readonly editingCommitEntryId?: string;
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
    external: undefined,
    editing: createEditingState(),
  };
}

export function replaceEntry(state: SyncState, updated: HistoryEntry): SyncState {
  const entries = new Map(state.entries);
  entries.set(updated.id, updated);
  const swap = (list: readonly HistoryEntry[]) =>
    list.map((e) => (e.id === updated.id ? updated : e));
  return { ...state, entries, past: swap(state.past), future: swap(state.future) };
}

export function pruneEntries(state: SyncState): SyncState {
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

export function withDisplayed(
  state: SyncState,
  doc: BoardDocument | undefined,
): { state: SyncState; prunedSelection?: string[] } {
  if (!doc) return { state: { ...state, displayed: undefined } };
  const editing = reconcileEditingWithBoard(state.editing, doc);
  const kept = state.selection.filter((key) => getElement(doc.elements, key) !== undefined);
  if (kept.length !== state.selection.length) {
    return {
      state: { ...state, displayed: doc, editing, selection: kept, selectionDirty: true },
      prunedSelection: kept,
    };
  }
  return { state: { ...state, displayed: doc, editing } };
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
