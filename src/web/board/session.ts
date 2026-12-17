import { createSignal, flush as flushSignals, onSettled } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  applyBoardMetaPatch,
  applyOperations,
  ApplyOperationsResponseSchema,
  BoardStateResponseSchema,
  getBoardRevision,
  getElement,
  UpdateBoardResponseSchema,
  WsServerMessageSchema,
  type BoardDocument,
  type BoardOperation,
  type UpdateBoardMetaInput,
  type WsClientMessage,
} from '../../shared';
import { api, errorMessage, navigate } from '../ui/api';
import { deepEqual, metadataDiff, restore } from './undo';

type Change = BoardOperation[] | UpdateBoardMetaInput;
type Entry = { id: string; before: BoardDocument; after: BoardDocument; metadata: boolean };
type PendingCommit = { kind: 'commit'; change: Change; entryId?: string };
type HistoryTravel = { kind: 'travel'; entryId: string; redo: boolean };
type PendingItem = PendingCommit | HistoryTravel;

function isEmptyChange(change: Change): boolean {
  return Array.isArray(change) ? change.length === 0 : Object.keys(change).length === 0;
}

function applyChangeToDoc(doc: BoardDocument, change: Change): BoardDocument {
  if (isEmptyChange(change)) return doc;
  return Array.isArray(change)
    ? applyOperations(doc, change).board
    : applyBoardMetaPatch(doc, change);
}

export function createSession(id: string) {
  const url = '/api/boards/' + id;
  const [board, setBoard] = createSignal<BoardDocument>();
  const [selection, setSelection] = createSignal<string[]>([]);
  const [online, setOnline] = createSignal(false);
  const [error, setError] = createSignal('');
  const [past, setPast] = createSignal<Entry[]>([]);
  const [future, setFuture] = createSignal<Entry[]>([]);
  const entriesById = new Map<string, Entry>();
  const pending: PendingItem[] = [];
  let server: BoardDocument | undefined;
  let socket: WebSocket | undefined;
  let closed = false;
  let retry = 500;
  let timer: number;
  let selectionDirty = false;
  let wsEpoch = 0;
  let lastWsResetEpoch = 0;
  let writeCount = 0;

  function send(message: WsClientMessage) {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  function select(ids: string[]) {
    setSelection(ids);
    flushSignals();
    selectionDirty = !send({ type: 'selection', boardId: id, selectedIds: ids });
  }

  function display(doc: BoardDocument) {
    setBoard(doc);
    const kept = selection().filter((key) => getElement(doc.elements, key));
    if (kept.length !== selection().length) select(kept);
    else flushSignals();
  }

  function applyServerState(doc: BoardDocument) {
    server = doc;
    display(pending.length ? projectPending(server) : server);
  }

  async function refresh() {
    const epoch = wsEpoch;
    const writes = writeCount;
    try {
      const state = await api(url, BoardStateResponseSchema);
      if (!board() && !selectionDirty) setSelection(state.selectedIds);
      // Accept unconditionally when no WS broadcast or write occurred during the GET
      // (supporting external cloud-sync replacements that lower or omit `revision`),
      // while ignoring stale in-flight GETs that raced with a live WS update or write.
      if (!server || (wsEpoch === epoch && writeCount === writes)) {
        applyServerState(state.board);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function focus() {
    send({ type: 'subscribe', boardId: id });
    send({ type: 'focus', boardId: id });
    if (selectionDirty) select(selection());
  }

  function connect() {
    socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    );
    socket.onopen = () => {
      retry = 500;
      setOnline(true);
      focus();
      void refresh();
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = WsServerMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === 'board:updated') {
        if (message.board.id === id) {
          wsEpoch++;
          if (
            server &&
            (getBoardRevision(message.board) < getBoardRevision(server) ||
              (getBoardRevision(message.board) === getBoardRevision(server) &&
                !deepEqual(message.board, server)))
          ) {
            lastWsResetEpoch = wsEpoch;
          }
          applyServerState(message.board);
        }
      } else if (message.boardId === id) {
        if (message.type === 'board:deleted') navigate('/');
        else if (!selectionDirty) setSelection(message.selectedIds);
      }
    };
    socket.onclose = () => {
      setOnline(false);
      if (closed) return;
      timer = window.setTimeout(connect, retry);
      retry = Math.min(retry * 2, 15000);
    };
  }

  onSettled(() => {
    void refresh();
    connect();
    window.addEventListener('focus', focus);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      socket?.close();
      window.removeEventListener('focus', focus);
    };
  });

  function resolvePendingChange(item: PendingItem, base: BoardDocument): Change {
    if (item.kind === 'commit') return item.change;
    const entry = entriesById.get(item.entryId);
    if (!entry) return [];
    const destination = item.redo ? entry.after : entry.before;
    const origin = item.redo ? entry.before : entry.after;
    return entry.metadata
      ? metadataDiff(origin, destination, base)
      : restore(origin, destination, base);
  }

  function pruneEntries() {
    if (pending.length) return;
    const activeIds = new Set<string>();
    for (const entry of past()) activeIds.add(entry.id);
    for (const entry of future()) activeIds.add(entry.id);
    for (const idKey of entriesById.keys()) {
      if (!activeIds.has(idKey)) entriesById.delete(idKey);
    }
  }

  function projectPending(base: BoardDocument): BoardDocument {
    let acc = base;
    for (const item of pending) {
      try {
        acc = applyChangeToDoc(acc, resolvePendingChange(item, acc));
      } catch {
        // Keep `acc` intact if a concurrent server update invalidated a queued optimistic op;
        // `drainPending` will surface the rejection and resync cleanly.
      }
    }
    return acc;
  }

  // Serialize writes, keeping optimistic edits visible through socket echoes and HTTP responses.
  async function drainPending() {
    while (pending.length) {
      const item = pending[0]!;
      const base = server ?? board()!;
      const change = resolvePendingChange(item, base);
      if (isEmptyChange(change)) {
        pending.shift();
        continue;
      }
      const epoch = wsEpoch;
      writeCount++;
      try {
        if (item.kind === 'commit' && item.entryId && server) {
          const existing = entriesById.get(item.entryId);
          if (existing) {
            const rebased: Entry = {
              ...existing,
              before: server,
              after: applyChangeToDoc(server, change),
            };
            entriesById.set(rebased.id, rebased);
            const replaceEntry = (entries: Entry[]) =>
              entries.map((e) => (e.id === rebased.id ? rebased : e));
            setPast(replaceEntry);
            setFuture(replaceEntry);
          }
        }
        const result = Array.isArray(change)
          ? await api(url + '/operations', ApplyOperationsResponseSchema, 'POST', {
              operations: change,
            })
          : await api(url, UpdateBoardResponseSchema, 'PATCH', change);
        if (
          !server ||
          wsEpoch === epoch ||
          (lastWsResetEpoch <= epoch && getBoardRevision(result.board) > getBoardRevision(server))
        ) {
          server = result.board;
        }
      } catch (err) {
        setError(errorMessage(err));
        setPast([]);
        setFuture([]);
        entriesById.clear();
        await refresh();
      }
      pending.shift();
    }
    pruneEntries();
    if (server) display(server);
  }

  function commit(change: Change, record = true) {
    const before = server ? projectPending(server) : board()!;
    try {
      // The optimistic board, undo history and server must agree on new element and definition ids.
      if (Array.isArray(change)) {
        change = change.map((op) => {
          if (op.op === 'upsert' && !op.element.id) {
            return {
              ...op,
              element: { ...op.element, id: `${op.element.type}_${nanoid(10)}` },
            };
          }
          if (op.op === 'defineProperty' && !op.property.id) {
            return { ...op, property: { ...op.property, id: 'prop_' + nanoid(8) } };
          }
          if (op.op === 'defineLabel' && !op.label.id) {
            return { ...op, label: { ...op.label, id: 'lbl_' + nanoid(8) } };
          }
          return op;
        });
      }
      const after = applyChangeToDoc(before, change);
      let entryId: string | undefined;
      if (record) {
        const entry: Entry = {
          id: nanoid(8),
          before,
          after,
          metadata: !Array.isArray(change),
        };
        entryId = entry.id;
        entriesById.set(entry.id, entry);
        setPast((entries) => [...entries.slice(-99), entry]);
        setFuture([]);
      }
      pending.push({ kind: 'commit', change, entryId });
      display(after);
      if (pending.length === 1) void drainPending();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  }

  function travel(redo = false) {
    const stack = redo ? future() : past();
    const tail = stack.at(-1);
    if (!tail) return;
    const entry = entriesById.get(tail.id) ?? tail;
    entriesById.set(entry.id, entry);
    const current = server ? projectPending(server) : board()!;
    const item: HistoryTravel = { kind: 'travel', entryId: entry.id, redo };
    try {
      const change = resolvePendingChange(item, current);
      const after = applyChangeToDoc(current, change);
      // Enqueue whenever earlier writes are still in flight so `drainPending` revalidates
      // the 3-way diff against the authoritative `server` after preceding writes complete.
      if (pending.length > 0 || !isEmptyChange(change)) {
        pending.push(item);
        if (pending.length === 1) void drainPending();
      }
      display(after);
      (redo ? setFuture : setPast)(stack.slice(0, -1));
      (redo ? setPast : setFuture)((entries) => [...entries, entry]);
      flushSignals();
      pruneEntries();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function rename(title: string, project: string) {
    const current = server ? projectPending(server) : board()!;
    const patch = metadataDiff(current, { title, project: project || null });
    if (Object.keys(patch).length) commit(patch);
  }

  return {
    board,
    selection,
    select,
    online,
    error,
    setError,
    commit,
    travel,
    rename,
    canUndo: () => !!past().length,
    canRedo: () => !!future().length,
  };
}

export type Session = ReturnType<typeof createSession>;
