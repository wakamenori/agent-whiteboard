import { createSignal, flush as flushSignals, onSettled } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  applyOperations,
  getBoardLabels,
  getBoardProperties,
  getElement,
  inCreationOrder,
  isCard,
  WsServerMessageSchema,
  type BoardDocument,
  type BoardOperation,
  type BoardStateResponse,
  type CardPropertiesPatch,
  type ElementPatch,
  type UpdateBoardMetaInput,
  type WsClientMessage,
} from '../shared';
import { api, errorMessage, navigate } from './api';
import { propertyValue } from './tableUtils';

type Change = BoardOperation[] | UpdateBoardMetaInput;
type Entry = { before: BoardDocument; after: BoardDocument; metadata: boolean };

function metadataDiff(from: BoardDocument, to: UpdateBoardMetaInput): UpdateBoardMetaInput {
  const patch: UpdateBoardMetaInput = {};
  if (from.title !== to.title) patch.title = to.title;
  if ((from.project ?? null) !== (to.project ?? null)) patch.project = to.project ?? null;
  return patch;
}

// Restore just the fields affected by this action, preserving unrelated live changes.
export function restore(
  from: BoardDocument,
  to: BoardDocument,
  current: BoardDocument,
): BoardOperation[] {
  const operations: BoardOperation[] = [];
  const before = getBoardProperties(from);
  const after = getBoardProperties(to);
  for (const property of after) {
    if (before.find((p) => p.id === property.id)?.name !== property.name) {
      operations.push({ op: 'defineProperty', property });
    }
  }
  const fromLabels = new Map(getBoardLabels(from).map((label) => [label.id, label]));
  const toLabels = new Map(getBoardLabels(to).map((label) => [label.id, label]));
  const liveLabels = new Map(getBoardLabels(current).map((label) => [label.id, label]));
  for (const [id, label] of toLabels) {
    const old = fromLabels.get(id);
    const live = liveLabels.get(id);
    if (!old || old.name !== label.name || old.color !== label.color) {
      const restored = {
        id,
        name: live && old?.name === label.name ? live.name : label.name,
        color: live && old?.color === label.color ? live.color : label.color,
      };
      operations.push({ op: 'defineLabel', label: restored });
      liveLabels.set(id, restored);
    }
  }
  const deleting = [...fromLabels.keys()].filter((id) => !toLabels.has(id) && liveLabels.has(id));
  for (const id of Object.keys(from.elements)) {
    if (!getElement(to.elements, id) && getElement(current.elements, id))
      operations.push({ op: 'delete', id });
  }
  for (const element of inCreationOrder(to.elements, Object.values(to.elements))) {
    const { id } = element;
    const old = getElement(from.elements, id);
    if (!old) {
      const restored =
        isCard(element) && element.labelIds
          ? { ...element, labelIds: element.labelIds.filter((key) => liveLabels.has(key)) }
          : element;
      operations.push({ op: 'upsert', element: restored });
    } else if (getElement(current.elements, id) && old !== element) {
      const patch: ElementPatch = {};
      if (isCard(old) && isCard(element) && old.properties !== element.properties) {
        const values: CardPropertiesPatch = {};
        for (const key of new Set([
          ...Object.keys(old.properties ?? {}),
          ...Object.keys(element.properties ?? {}),
        ])) {
          const toVal = propertyValue(element, key);
          if (toVal !== propertyValue(old, key)) values[key] = toVal ?? null;
        }
        if (Object.keys(values).length) patch.properties = values;
      }
      if (isCard(old) && isCard(element) && old.labelIds !== element.labelIds) {
        const fromIds = old.labelIds ?? [];
        const toIds = element.labelIds ?? [];
        const fromSet = new Set(fromIds);
        const toSet = new Set(toIds);
        // Both patch lists must reference live definitions. Deletions run after these updates.
        const added = toIds.filter(
          (key) => !fromSet.has(key) && liveLabels.has(key) && toLabels.has(key),
        );
        const removed = fromIds.filter((key) => !toSet.has(key) && liveLabels.has(key));
        if (added.length) patch.addLabelIds = added;
        if (removed.length) patch.removeLabelIds = removed;
      }
      for (const field of new Set([...Object.keys(old), ...Object.keys(element)])) {
        if (field === 'properties' || field === 'labelIds') continue;
        const key = field as keyof typeof element;
        if (old[key] !== element[key])
          Object.assign(patch, { [field]: element[key] ?? (field === 'label' ? '' : null) });
      }
      if (Object.keys(patch).length) operations.push({ op: 'update', id, patch });
    }
  }
  for (const { id } of before) {
    if (!after.some((p) => p.id === id) && getBoardProperties(current).some((p) => p.id === id)) {
      operations.push({ op: 'deleteProperty', id });
    }
  }
  for (const id of deleting) operations.push({ op: 'deleteLabel', id });
  return operations;
}

export function createSession(id: string) {
  const url = '/api/boards/' + id;
  const [board, setBoard] = createSignal<BoardDocument>();
  const [selection, setSelection] = createSignal<string[]>([]);
  const [online, setOnline] = createSignal(false);
  const [error, setError] = createSignal('');
  const [past, setPast] = createSignal<Entry[]>([]);
  const [future, setFuture] = createSignal<Entry[]>([]);
  const pending: Change[] = [];
  let server: BoardDocument | undefined;
  let socket: WebSocket | undefined;
  let closed = false;
  let retry = 500;
  let timer: number;
  let selectionDirty = false;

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

  function accept(doc: BoardDocument) {
    if (!server || doc.updatedAt >= server.updatedAt) server = doc;
    if (!pending.length) display(server);
  }

  async function refresh() {
    try {
      const state = await api<BoardStateResponse>(url);
      if (!board() && !selectionDirty) setSelection(state.selectedIds);
      accept(state.board);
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
        if (message.board.id === id) accept(message.board);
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

  // Serialize writes, keeping optimistic edits visible through socket echoes and HTTP responses.
  async function drainPending() {
    while (pending.length) {
      const change = pending[0]!;
      try {
        const result = Array.isArray(change)
          ? await api<{ board: BoardDocument }>(url + '/operations', 'POST', { operations: change })
          : await api<{ board: BoardDocument }>(url, 'PATCH', change);
        accept(result.board);
      } catch (err) {
        setError(errorMessage(err));
        setPast([]);
        setFuture([]);
        await refresh();
      }
      pending.shift();
    }
    if (server) display(server);
  }

  function commit(change: Change, record = true) {
    const before = board()!;
    try {
      // The optimistic board, undo history and server must agree on new definition ids.
      if (Array.isArray(change)) {
        change = change.map((op) => {
          if (op.op === 'defineProperty' && !op.property.id) {
            return { ...op, property: { ...op.property, id: 'prop_' + nanoid(8) } };
          }
          if (op.op === 'defineLabel' && !op.label.id) {
            return { ...op, label: { ...op.label, id: 'lbl_' + nanoid(8) } };
          }
          return op;
        });
      }
      const after = Array.isArray(change)
        ? applyOperations(before, change).board
        : {
            ...before,
            title: change.title ?? before.title,
            project: change.project === undefined ? before.project : (change.project ?? undefined),
          };
      if (record) {
        setPast((entries) => [
          ...entries.slice(-99),
          { before, after, metadata: !Array.isArray(change) },
        ]);
        setFuture([]);
      }
      pending.push(change);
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
    const entry = stack.at(-1);
    if (!entry) return;
    const destination = redo ? entry.after : entry.before;
    const origin = redo ? entry.before : entry.after;
    const change = entry.metadata
      ? metadataDiff(origin, destination)
      : restore(origin, destination, board()!);
    if ((Array.isArray(change) && !change.length) || commit(change, false)) {
      (redo ? setFuture : setPast)(stack.slice(0, -1));
      (redo ? setPast : setFuture)((entries) => [...entries, entry]);
    }
  }

  function rename(title: string, project: string) {
    const patch = metadataDiff(board()!, { title, project: project || null });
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
