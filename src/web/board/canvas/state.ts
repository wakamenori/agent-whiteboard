import { currentWire, sameBox, snapPort, nearestPort, type Snap } from './connector';
import { createQuickEditor } from './editor';
import { planQuick, type QuickRequest } from './quick';
import { touchesLockedFrame, wrapSelection } from './organize';
import { createMemo, createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  elementPlainText,
  getElement,
  connectorBoxIds,
  type BoardOperation,
  type ColorToken,
  isBox,
  isRichTextElement,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type ConnectorEndpoint,
  type ElementPatch,
  type Point,
  type ShapeKind,
} from '../../../shared';
import type { Session } from '../session';
import {
  buildInsertedBoxOps,
  arrange,
  type InsertableBoxType,
  type Layout,
  editableTextField,
  resolveConnectorSectionId,
} from './actions';
import { getBox, resolveEdgeLabelPositions, routeConnectorEndpoints, type Rect } from './geometry';
import { computeSelectionWorldBounds, type Gesture } from './gestures';
import { createImagePlacer } from './imageInput';
import type { Tool } from './shortcuts';
import type { Viewport } from './viewport';

export interface CanvasProps {
  board: () => BoardDocument;
  capture?: boolean;
  session: Session;
  viewport: Viewport;
  locked: () => ReadonlySet<string>;
  toggleLock: (id: string) => void;
  stickyColor: () => ColorToken;
  setStickyColor: (color: ColorToken) => void;
  recover: (value: string) => void;
}

export function toScreenRect(viewport: Viewport, box: Rect | undefined) {
  if (!box) return undefined;
  const { zoom } = viewport.view();
  return { ...viewport.screen(box), width: box.width * zoom, height: box.height * zoom };
}

function createCanvasSelection(props: CanvasProps, visible: () => BoardElements) {
  function commit(ops: BoardOperation[]) {
    try {
      if (touchesLockedFrame(props.board(), ops, props.locked())) {
        props.session.setError('Unlock the section background first.');
        return false;
      }
    } catch {
      props.session.setError('The board changed. Try the operation again.');
      return false;
    }
    return !!ops.length && props.session.commit(ops);
  }
  const selected = createMemo(() =>
    props.session.selection().flatMap((id) => getElement(visible(), id) ?? []),
  );
  const single = createMemo(() => {
    const e = selected()[0];
    return e && selected().length === 1 && isBox(e) ? e : undefined;
  });
  const selectionRect = createMemo(() =>
    toScreenRect(props.viewport, computeSelectionWorldBounds(visible(), selected())),
  );
  const remove = () => {
    const items = selected();
    const sections = new Set(items.filter((e) => e.type === 'section').map((e) => e.id));
    const count = Object.values(props.board().elements).filter(
      (e) => e.type === 'connector' && connectorBoxIds(e).some((id) => sections.has(id)),
    ).length;
    if (
      count &&
      !window.confirm(
        'Removing the frame will also remove ' + count + ' attached connection(s). Continue?',
      )
    )
      return;
    commit(items.map((e) => ({ op: 'delete', id: e.id })));
  };
  const update = (patch: ElementPatch) => {
    const sticky = single()?.type === 'sticky';
    if (commit(selected().map((e) => ({ op: 'update', id: e.id, patch }))) && sticky && patch.color)
      props.setStickyColor(patch.color);
  };

  function layout(mode: Layout) {
    const items = selected();
    if (!commit(arrange(props.board().elements, items, mode))) return;
    const rect = computeSelectionWorldBounds(props.board().elements, selected());
    if (rect) props.viewport.reveal(rect);
  }
  return { selected, single, selectionRect, remove, update, commit, layout };
}

function createConnectorPreview(props: CanvasProps, gesture: () => Gesture | undefined) {
  const viewport = props.viewport;
  const elements = () => props.board().elements;
  const [source, writeSource] = createSignal<ConnectorEndpoint>();
  const [cursor, writeCursor] = createSignal<Point>();
  const [candidate, setCandidate] = createSignal<Snap>();
  const [dragged, setDragged] = createSignal(false);
  function setSource(ep?: ConnectorEndpoint, at?: Point) {
    const box = ep?.kind === 'box' ? getBox(elements(), ep.id) : undefined;
    writeSource(
      ep?.kind === 'box' && box && !ep.side && at
        ? { ...ep, ...nearestPort(box, at, viewport.view().zoom) }
        : ep,
    );
    setCandidate(undefined);
    setDragged(false);
    writeCursor(at);
  }
  function setCursor(p?: Point) {
    writeCursor(p);
    const ep = source();
    if (!ep || !p) return;
    const g = gesture();
    if (g?.type === 'link' && !dragged()) {
      const current = viewport.screen(p);
      if (Math.hypot(g.start.x - current.x, g.start.y - current.y) < 8) return;
      setDragged(true);
    }
    setCandidate(
      snapPort(elements(), ep.kind === 'box' ? ep.id : null, p, viewport.view().zoom, candidate()),
    );
  }
  const snap = createMemo(() => {
    const g = gesture();
    if (g?.type === 'wire') return currentWire(elements(), g) ? g.draft?.snap : undefined;
    return candidate();
  });
  const snappedTarget = () => snap()?.box;
  const wire = createMemo(() => {
    const from = source(),
      end = cursor(),
      target = snap();
    if (!from || !end || (gesture()?.type === 'link' && !dragged())) return;
    const to: ConnectorEndpoint = target
      ? { kind: 'box', id: target.box.id, ...target.port }
      : { kind: 'point', x: end.x, y: end.y };
    return routeConnectorEndpoints(elements(), from, to);
  });
  const snapRect = createMemo(() => toScreenRect(viewport, snappedTarget()));
  return { source, setSource, cursor, setCursor, snap, dragged, snappedTarget, wire, snapRect };
}

function createCanvasTools(
  props: CanvasProps,
  gesture: () => Gesture | undefined,
  selection: ReturnType<typeof createCanvasSelection>,
  startEditing: (element: BoardElement | undefined) => void,
) {
  const elements = () => props.board().elements;
  const [tool, setTool] = createSignal<Tool>('select');
  const [kind, setKind] = createSignal<ShapeKind>('rounded');
  const link = createConnectorPreview(props, gesture);

  function choose(next: Tool) {
    link.setSource(undefined);
    link.setCursor(undefined);
    setTool(next);
  }

  function insert(type: InsertableBoxType, at: Point) {
    const id = type + '_' + nanoid(10);
    if (
      selection.commit(buildInsertedBoxOps(elements(), id, type, kind(), at, props.stickyColor()))
    ) {
      choose('select');
      props.session.select([id]);
      startEditing(getElement(elements(), id));
    }
  }

  function connect(start: ConnectorEndpoint, dest: ConnectorEndpoint) {
    const snap = link.snap();
    if (
      (snap && !sameBox(elements(), snap.box)) ||
      (start.kind === 'box' && !getBox(elements(), start.id))
    ) {
      props.session.setError('Connection changed. Try again.');
      choose('select');
      return;
    }
    const end = snap ? { kind: 'box' as const, id: snap.box.id, ...snap.port } : dest;

    const self = start.kind === 'box' && end.kind === 'box' && start.id === end.id;
    if (!self) {
      const id = 'connector_' + nanoid(10);
      const sectionId = resolveConnectorSectionId(elements(), start, end);
      const element = { id, type: 'connector' as const, start, end, sectionId };
      if (selection.commit([{ op: 'upsert', element }])) props.session.select([id]);
    }
    choose('select');
  }

  return { ...link, tool, kind, setKind, choose, insert, connect };
}

function createCanvasEditing(props: CanvasProps) {
  const elements = () => props.board().elements;
  const [plainEditing, setPlainEditing] = createSignal<BoardElement>();
  const [richPreviewHeight, setRichPreviewHeight] = createSignal<number>();

  const activeRichEdit = createMemo(() => {
    const current = props.session.editing();
    return current.status === 'active' && current.surface === 'canvas' ? current : undefined;
  });
  const editingId = () => activeRichEdit()?.elementId ?? plainEditing()?.id;
  const isEditing = () => Boolean(activeRichEdit() || plainEditing());

  function startEditing(element: BoardElement | undefined) {
    if (!element) return;
    if (isRichTextElement(element)) {
      setPlainEditing(undefined);
      props.session.startEdit(element.id, 'canvas');
      return;
    }
    if (editableTextField(element) === null) return;
    setPlainEditing(element);
  }

  function finish(value?: string) {
    const draft = plainEditing();
    if (!draft) return;
    setPlainEditing(undefined);
    if (value === undefined || elementPlainText(draft) === value) return;
    const live = getElement(elements(), draft.id);
    if (!live || elementPlainText(live) !== elementPlainText(draft)) {
      props.recover(value);
      return;
    }
    const field = editableTextField(draft);
    if (!field) return;
    props.session.commit([{ op: 'update', id: draft.id, patch: { [field]: value } }]);
  }

  return {
    plainEditing,
    activeRichEdit,
    editingId,
    isEditing,
    startEditing,
    richPreviewHeight,
    setRichPreviewHeight,
    finish,
  };
}

function createWrap(
  props: CanvasProps,
  selection: ReturnType<typeof createCanvasSelection>,
  editor: ReturnType<typeof createCanvasEditing>,
) {
  const elements = () => props.board().elements;
  const [wrapId, setWrapId] = createSignal<string>();
  const wrap = createMemo(() => {
    const id = wrapId();
    return id ? wrapSelection(elements(), selection.selected(), id) : undefined;
  });
  function startWrap() {
    const id = 'section_' + nanoid(10);
    if (!wrapSelection(elements(), selection.selected(), id)) {
      props.session.setError('Choose objects in the same section.');
      return;
    }
    setWrapId(id);
  }
  function confirmWrap() {
    const plan = wrap();
    setWrapId(undefined);
    if (!plan || !selection.commit(plan.operations)) return;
    props.session.select([plan.frame.id]);
    editor.startEditing(getElement(elements(), plan.frame.id));
  }

  return { wrap, startWrap, confirmWrap, setWrapId };
}

function createDisplay(props: CanvasProps, edit: ReturnType<typeof createCanvasEditing>) {
  const elements = () => props.board().elements;
  const [hoveredWire, setHoveredWire] = createSignal<string>();
  const [gesture, setGesture] = createSignal<Gesture>();
  const [preview, setPreview] = createSignal<BoardElements>();
  const [marquee, setMarquee] = createSignal<Rect>();
  const visible = createMemo(() => {
    const base = elements();
    const action = gesture();
    if (action?.type === 'wire' && action.draft) {
      const live = currentWire(base, action);
      if (live) return { ...base, [live.id]: { ...live, ...action.draft.patch } };
    }
    const activePreview = preview();
    const merged = activePreview ? { ...base, ...activePreview } : base;
    const rich = edit.activeRichEdit();
    const previewH = edit.richPreviewHeight();
    if (rich && previewH !== undefined) {
      const target = getElement(merged, rich.elementId);
      if (target && isBox(target) && previewH > target.height) {
        return { ...merged, [target.id]: { ...target, height: previewH } };
      }
    }
    const plain = edit.plainEditing();
    return plain && !getElement(merged, plain.id) ? { ...merged, [plain.id]: plain } : merged;
  });
  const keys = createMemo(() => Object.keys(visible()));
  const labelPositions = createMemo(() => resolveEdgeLabelPositions(visible()));

  return {
    hoveredWire,
    setHoveredWire,
    gesture,
    setGesture,
    preview,
    setPreview,
    marquee,
    setMarquee,
    visible,
    keys,
    labelPositions,
  };
}
export function createCanvasState(props: CanvasProps) {
  const elements = () => props.board().elements;
  const [space, setSpace] = createSignal(false);
  const edit = createCanvasEditing(props);
  const quick = createQuickEditor(props);
  const [hover, setHover] = createSignal<QuickRequest>();
  const display = createDisplay(props, edit);
  const { visible, gesture } = display;
  const selection = createCanvasSelection(props, visible);
  const tools = createCanvasTools(props, gesture, selection, edit.startEditing);
  const images = createImagePlacer({
    board: props.board,
    session: props.session,
    viewport: props.viewport,
    commit: selection.commit,
    choose: tools.choose,
  });
  const previewIds = { id: nanoid(12), lineId: nanoid(12) };
  const isEditing = () => edit.isEditing() || !!quick.quickEditing();
  const candidate = createMemo(() => {
    const g = gesture();
    if (g?.type === 'link' && g.quick && !tools.snappedTarget()) {
      const at = tools.dragged() ? tools.cursor() : undefined;
      return planQuick(elements(), { ...previewIds, ...g.quick, at }, '');
    }
    const req = hover();
    return !g && req && req.originId === selection.single()?.id && !isEditing()
      ? planQuick(elements(), req, '')
      : quick.next();
  });
  return {
    ...selection,
    ...display,
    ...edit,
    ...quick,
    ...tools,
    ...images,
    ...createWrap(props, selection, edit),
    isEditing,
    candidate,
    setHover,
    space,
    setSpace,
    stickyColor: props.stickyColor,
    addNext() {
      const item = selection.single();
      if (item) quick.continueFrom(item.id);
    },
  };
}
export type CanvasState = ReturnType<typeof createCanvasState>;
