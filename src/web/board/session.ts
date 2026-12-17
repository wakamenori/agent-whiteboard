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
type Entry = {
  id: string;
  before: BoardDocument;
  after: BoardDocument;
  metadata: boolean;
};
type AppliedSnapshot = {
  previousBoard: BoardDocument;
  board: BoardDocument;
};
type PendingCommit = {
  kind: 'commit';
  change: Change;
  entryId?: string;
  mutationId?: string;
  confirmedSocketEpoch?: number;
  appliedOnServer?: AppliedSnapshot;
  dispatched?: boolean;
  echoed?: boolean;
};
type HistoryTravel = {
  kind: 'travel';
  entryId: string;
  redo: boolean;
  mutationId?: string;
  confirmedSocketEpoch?: number;
  appliedOnServer?: AppliedSnapshot;
  dispatched?: boolean;
  echoed?: boolean;
};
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
  let lastWsBoard: BoardDocument | undefined;
  let socket: WebSocket | undefined;
  let closed = false;
  let retry = 500;
  let timer: number;
  let selectionDirty = false;
  let wsEpoch = 0;
  let lastWsResetEpoch = 0;
  let socketEpoch = 0;
  let refreshSeq = 0;
  let latestAcceptedRefreshSeq = 0;
  let writeCount = 0;
  let completedWriteCount = 0;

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

  function updateStoredEntry(updated: Entry) {
    entriesById.set(updated.id, updated);
    const replace = (entries: Entry[]) => entries.map((e) => (e.id === updated.id ? updated : e));
    setPast(replace);
    setFuture(replace);
  }

  function rebaseDispatchedHead(baseDoc: BoardDocument) {
    const head = pending[0];
    if (
      head?.dispatched &&
      !head.echoed &&
      !head.appliedOnServer &&
      head.kind === 'commit' &&
      head.entryId
    ) {
      try {
        const existing = entriesById.get(head.entryId);
        if (existing) {
          updateStoredEntry({
            ...existing,
            before: baseDoc,
            after: applyChangeToDoc(baseDoc, head.change),
          });
        }
      } catch {
        // Ignore if head.change conflicts with baseDoc; drainPending handles rejection.
      }
    }
  }

  function applyServerState(doc: BoardDocument) {
    server = doc;
    display(pending.length ? projectPendingState(server).doc : server);
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const epoch = wsEpoch;
    const writes = writeCount;
    const completedWrites = completedWriteCount;
    const refreshConnEpoch = socketEpoch;
    const headAtStart = pending[0];
    const pendingMutationId =
      headAtStart?.dispatched && headAtStart.mutationId ? headAtStart.mutationId : undefined;
    const headers = pendingMutationId
      ? { 'X-WB-Pending-Mutation-Id': pendingMutationId }
      : undefined;
    try {
      const state = await api(url, BoardStateResponseSchema, 'GET', undefined, headers);
      if (seq < latestAcceptedRefreshSeq) return;
      if (!board() && !selectionDirty) setSelection(state.selectedIds);

      const currentHead = pending[0];
      const applied =
        currentHead &&
        currentHead === headAtStart &&
        pendingMutationId !== undefined &&
        state.appliedMutation?.mutationId === pendingMutationId
          ? state.appliedMutation
          : undefined;

      if (applied && currentHead) {
        currentHead.appliedOnServer = applied;
        if (currentHead.kind === 'commit' && currentHead.entryId) {
          const existing = entriesById.get(currentHead.entryId);
          if (existing) {
            updateStoredEntry({
              ...existing,
              before: applied.previousBoard,
              after: applied.board,
            });
          }
        }
      }

      // Accept unconditionally when no WS broadcast or write occurred during the GET
      // (supporting external cloud-sync replacements that lower or omit `revision`),
      // while ignoring stale in-flight GETs that raced with a live WS update or write.
      if (
        !server ||
        (wsEpoch === epoch && writeCount === writes && completedWriteCount === completedWrites)
      ) {
        latestAcceptedRefreshSeq = seq;
        const rev = getBoardRevision(state.board);
        const prevBoard = lastWsBoard ?? server;
        const changedFromPrev =
          prevBoard !== undefined &&
          (rev !== getBoardRevision(prevBoard) || !deepEqual(state.board, prevBoard));
        const isReset =
          prevBoard !== undefined &&
          (rev < getBoardRevision(prevBoard) ||
            (rev === getBoardRevision(prevBoard) && !deepEqual(state.board, prevBoard)));

        if (applied && currentHead) {
          currentHead.echoed = true;
        } else {
          if (
            currentHead &&
            currentHead === headAtStart &&
            currentHead.dispatched &&
            !currentHead.echoed &&
            !currentHead.appliedOnServer &&
            socketEpoch === refreshConnEpoch
          ) {
            currentHead.confirmedSocketEpoch = refreshConnEpoch;
          }
          rebaseDispatchedHead(state.board);
        }

        const isPostAppliedReset =
          applied !== undefined &&
          (rev < getBoardRevision(applied.board) ||
            (rev === getBoardRevision(applied.board) && !deepEqual(state.board, applied.board)));

        if (changedFromPrev || applied !== undefined) {
          wsEpoch++;
          if (isReset || isPostAppliedReset) {
            lastWsResetEpoch = wsEpoch;
          }
        }
        lastWsBoard = state.board;
        applyServerState(state.board);
      } else {
        if (applied && currentHead && server) {
          currentHead.echoed = true;
          display(projectPendingState(server).doc);
        }
        if (!closed && wsEpoch === epoch) {
          void refresh();
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function focus() {
    const head = pending[0];
    const pendingMutationId =
      head?.dispatched && !head.echoed && !head.appliedOnServer && head.mutationId
        ? head.mutationId
        : undefined;
    send({
      type: 'subscribe',
      boardId: id,
      ...(pendingMutationId ? { pendingMutationId } : {}),
    });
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
          const rev = getBoardRevision(message.board);
          const isExternalReset =
            lastWsBoard !== undefined
              ? rev < getBoardRevision(lastWsBoard) ||
                (rev === getBoardRevision(lastWsBoard) && !deepEqual(message.board, lastWsBoard))
              : server !== undefined &&
                (rev < getBoardRevision(server) ||
                  (rev === getBoardRevision(server) && !deepEqual(message.board, server)));

          const head = pending[0];
          const isOwnEcho = Boolean(
            head?.dispatched &&
            !head.echoed &&
            head.mutationId !== undefined &&
            message.mutationId === head.mutationId,
          );
          if (!isOwnEcho && head?.dispatched && !head.echoed && head.appliedOnServer) {
            head.echoed = true;
          }

          if (isOwnEcho && head) {
            head.echoed = true;
            if (head.kind === 'commit' && head.entryId) {
              const existing = entriesById.get(head.entryId);
              if (existing) {
                updateStoredEntry({
                  ...existing,
                  before: message.previousBoard ?? existing.before,
                  after: message.board,
                });
              }
            }
            if (isExternalReset) {
              lastWsBoard = message.board;
              lastWsResetEpoch = wsEpoch;
              applyServerState(message.board);
            } else {
              if (!lastWsBoard || rev > getBoardRevision(lastWsBoard)) {
                lastWsBoard = message.board;
              }
              if (!server || rev >= getBoardRevision(server)) {
                applyServerState(message.board);
              } else if (pending.length) {
                display(projectPendingState(server).doc);
              }
            }
          } else if (isExternalReset) {
            lastWsBoard = message.board;
            lastWsResetEpoch = wsEpoch;
            rebaseDispatchedHead(message.board);
            applyServerState(message.board);
          } else {
            if (!lastWsBoard || rev > getBoardRevision(lastWsBoard)) {
              lastWsBoard = message.board;
            }
            if (!server || rev > getBoardRevision(server)) {
              rebaseDispatchedHead(message.board);
            }
            if (!server || rev >= getBoardRevision(server)) {
              applyServerState(message.board);
            } else if (pending.length) {
              display(projectPendingState(server).doc);
            }
          }
        }
      } else if (message.type === 'mutation:applied') {
        if (message.boardId === id) {
          const head = pending[0];
          if (
            head?.dispatched &&
            !head.echoed &&
            head.mutationId !== undefined &&
            message.appliedMutation.mutationId === head.mutationId
          ) {
            head.appliedOnServer = message.appliedMutation;
            if (head.kind === 'commit' && head.entryId) {
              const existing = entriesById.get(head.entryId);
              if (existing) {
                updateStoredEntry({
                  ...existing,
                  before: message.appliedMutation.previousBoard,
                  after: message.appliedMutation.board,
                });
              }
            }
          }
        }
      } else if (message.boardId === id) {
        if (message.type === 'board:deleted') navigate('/');
        else if (!selectionDirty) setSelection(message.selectedIds);
      }
    };
    socket.onclose = () => {
      socketEpoch++;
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

  function resolvePendingChange(
    item: PendingItem,
    base: BoardDocument,
    lookup: ReadonlyMap<string, Entry> = entriesById,
  ): Change {
    if (item.kind === 'commit') return item.change;
    const entry = lookup.get(item.entryId);
    if (!entry) return [];
    const destination = item.redo ? entry.after : entry.before;
    const origin = item.redo ? entry.before : entry.after;
    return entry.metadata
      ? metadataDiff(origin, destination, base)
      : restore(origin, destination, base);
  }

  function pruneEntries() {
    const activeIds = new Set<string>();
    for (const entry of past()) activeIds.add(entry.id);
    for (const entry of future()) activeIds.add(entry.id);
    for (const item of pending) {
      if (item.entryId) activeIds.add(item.entryId);
    }
    for (const idKey of entriesById.keys()) {
      if (!activeIds.has(idKey)) entriesById.delete(idKey);
    }
  }

  function projectPendingState(base: BoardDocument): {
    doc: BoardDocument;
    entries: Map<string, Entry>;
  } {
    let acc = base;
    const simulated = new Map(entriesById);
    for (const item of pending) {
      if (item.echoed) continue;
      try {
        const change = resolvePendingChange(item, acc, simulated);
        const next = applyChangeToDoc(acc, change);
        if (item.kind === 'commit' && item.entryId && !item.appliedOnServer) {
          const existing = simulated.get(item.entryId);
          if (existing) {
            simulated.set(item.entryId, { ...existing, before: acc, after: next });
          }
        }
        acc = next;
      } catch {
        // Keep `acc` intact if a concurrent server update invalidated a queued optimistic op;
        // `drainPending` will surface the rejection and resync cleanly.
      }
    }
    return { doc: acc, entries: simulated };
  }

  // Serialize writes, keeping optimistic edits visible through socket echoes and HTTP responses.
  async function drainPending() {
    while (pending.length) {
      const item = pending[0]!;
      const preDispatchServer = server;
      const base = preDispatchServer ?? board()!;
      const change = resolvePendingChange(item, base);
      if (isEmptyChange(change)) {
        pending.shift();
        continue;
      }
      const epoch = wsEpoch;
      writeCount++;
      const mutationId = nanoid(10);
      const headers = { 'X-WB-Mutation-Id': mutationId };
      try {
        item.dispatched = true;
        item.mutationId = mutationId;
        item.confirmedSocketEpoch = socketEpoch;
        if (item.kind === 'commit' && item.entryId && preDispatchServer) {
          const existing = entriesById.get(item.entryId);
          if (existing) {
            updateStoredEntry({
              ...existing,
              before: preDispatchServer,
              after: applyChangeToDoc(preDispatchServer, change),
            });
          }
        }
        const result = Array.isArray(change)
          ? await api(
              url + '/operations',
              ApplyOperationsResponseSchema,
              'POST',
              { operations: change },
              headers,
            )
          : await api(url, UpdateBoardResponseSchema, 'PATCH', change, headers);

        if (item.kind === 'commit' && item.entryId) {
          const existing = entriesById.get(item.entryId);
          if (existing) {
            const predecessor = result.previousBoard ?? existing.before;
            updateStoredEntry({
              ...existing,
              before: predecessor,
              after: result.board,
            });
          }
        }

        completedWriteCount++;
        const executedAfterReset = !item.echoed && socketEpoch === item.confirmedSocketEpoch;
        if (
          !server ||
          wsEpoch === epoch ||
          ((lastWsResetEpoch <= epoch || executedAfterReset) &&
            getBoardRevision(result.board) > getBoardRevision(server))
        ) {
          server = result.board;
        }
      } catch (err) {
        completedWriteCount++;
        setError(errorMessage(err));
        const remainingCommits = new Set<string>();
        for (const queued of pending.slice(1)) {
          if (queued.kind === 'commit' && queued.entryId) remainingCommits.add(queued.entryId);
        }
        setPast((entries) => entries.filter((e) => remainingCommits.has(e.id)));
        setFuture([]);
        await refresh();
      }
      pending.shift();
      pruneEntries();
    }
    pruneEntries();
    if (server) display(server);
  }

  function commit(change: Change, record = true) {
    const before = server ? projectPendingState(server).doc : board()!;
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
    const projected = server
      ? projectPendingState(server)
      : { doc: board()!, entries: entriesById };
    const item: HistoryTravel = { kind: 'travel', entryId: entry.id, redo };
    try {
      const change = resolvePendingChange(item, projected.doc, projected.entries);
      const after = applyChangeToDoc(projected.doc, change);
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
    const current = server ? projectPendingState(server).doc : board()!;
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
