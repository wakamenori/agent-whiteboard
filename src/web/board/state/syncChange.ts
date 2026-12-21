import {
  plainText,
  applyBoardMetaPatch,
  applyOperations,
  getBoardRevision,
  type BoardDocument,
  type BoardOperation,
  type UpdateBoardMetaInput,
} from '../../../shared';
import { metadataDiff, restore } from './undo';

export type Change = BoardOperation[] | UpdateBoardMetaInput;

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

export function unsavedText({
  pending,
  editingCommitEntryId,
}: {
  pending: readonly PendingItem[];
  editingCommitEntryId?: string;
}): string[] {
  const item = pending[0];
  if (
    item?.kind !== 'commit' ||
    item.echoed ||
    !Array.isArray(item.change) ||
    (item.entryId && item.entryId === editingCommitEntryId)
  )
    return [];
  return item.change.flatMap((op) => {
    if (op.op === 'update') {
      const { text, title, label } = op.patch;
      return (text !== undefined ? plainText(text) : (title ?? label)) || [];
    }
    if (op.op === 'upsert' && 'text' in op.element && op.element.text)
      return plainText(op.element.text) || [];
    return [];
  });
}

export function isEmptyChange(change: Change): boolean {
  return Array.isArray(change) ? change.length === 0 : Object.keys(change).length === 0;
}

function nextDeterministicId(prefix: string, used: Set<string>): string {
  if (!used.has(prefix)) {
    used.add(prefix);
    return prefix;
  }
  let seq = 1;
  while (used.has(`${prefix}_${seq}`)) seq += 1;
  const candidate = `${prefix}_${seq}`;
  used.add(candidate);
  return candidate;
}

export function ensureDeterministicChangeIds(doc: BoardDocument, change: Change): Change {
  if (!Array.isArray(change)) return change;
  const needsId = change.some(
    (op) =>
      (op.op === 'upsert' && !op.element.id) ||
      (op.op === 'defineProperty' && !op.property.id) ||
      (op.op === 'defineLabel' && !op.label.id),
  );
  if (!needsId) return change;
  const rev = getBoardRevision(doc);
  const used = new Set<string>([
    ...Object.keys(doc.elements),
    ...(doc.properties?.map((p) => p.id) ?? []),
    ...(doc.labels?.map((l) => l.id) ?? []),
  ]);
  for (const op of change) {
    if (op.op === 'upsert' && op.element.id) used.add(op.element.id);
    else if (op.op === 'defineProperty' && op.property.id) used.add(op.property.id);
    else if (op.op === 'defineLabel' && op.label.id) used.add(op.label.id);
  }
  return change.map((op, idx) => {
    if (op.op === 'upsert' && !op.element.id) {
      const id = nextDeterministicId(`${op.element.type}_r${rev}_${idx}`, used);
      return { ...op, element: { ...op.element, id } };
    }
    if (op.op === 'defineProperty' && !op.property.id) {
      const id = nextDeterministicId(`prop_r${rev}_${idx}`, used);
      return { ...op, property: { ...op.property, id } };
    }
    if (op.op === 'defineLabel' && !op.label.id) {
      const id = nextDeterministicId(`lbl_r${rev}_${idx}`, used);
      return { ...op, label: { ...op.label, id } };
    }
    return op;
  });
}

export function applyChangeToDoc(doc: BoardDocument, change: Change): BoardDocument {
  if (isEmptyChange(change)) return doc;
  const normalized = ensureDeterministicChangeIds(doc, change);
  return Array.isArray(normalized)
    ? applyOperations(doc, normalized, doc.updatedAt).board
    : applyBoardMetaPatch(doc, normalized, doc.updatedAt);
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

export function resolveItemChange(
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

function updateSimulatedEntry(
  simulated: Map<string, HistoryEntry>,
  item: PendingItem,
  before: BoardDocument,
  after: BoardDocument,
): void {
  if (item.kind !== 'commit' || !item.entryId) return;
  const existing = simulated.get(item.entryId);
  if (existing) simulated.set(item.entryId, { ...existing, before, after });
}

export function projectPending(
  state: {
    readonly pending: readonly PendingItem[];
    readonly entries: ReadonlyMap<string, HistoryEntry>;
  },
  base: BoardDocument,
): { doc: BoardDocument; entries: Map<string, HistoryEntry> } {
  let acc = base;
  const simulated = new Map(state.entries);
  for (const item of state.pending) {
    if (item.echoed) continue;
    try {
      const change = resolveItemChange(item, acc, simulated);
      const next = applyChangeToDoc(acc, change);
      updateSimulatedEntry(simulated, item, acc, next);
      acc = next;
    } catch {
      // Keep `acc` intact if a concurrent server update invalidated a queued optimistic op.
    }
  }
  return { doc: acc, entries: simulated };
}
