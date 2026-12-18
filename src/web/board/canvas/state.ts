import { createMemo, createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isBox,
  isCard,
  type BoardOperation,
  type ColorToken,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ElementPatch,
  type Point,
  type Anchor,
  type ShapeKind,
} from '../../../shared';
import type { Session } from '../session';
import { arrange, type Layout } from './actions';
import { createEditor, quickRequest } from './editor';
import { planQuick, type QuickRequest } from './quick';
import { touchesLockedFrame, wrapSelection } from './organize';
import { sameBox, currentWire, nearestPort, type Snap } from './connector';
import { curve, getBox, resolveEdgeLabelPositions, type Rect } from './geometry';
import {
  buildInsertedBoxOps,
  linkIntent,
  computeSelectionWorldBounds,
  type Gesture,
} from './gestures';
import type { Tool } from './shortcuts';
import type { Viewport } from './viewport';

export interface CanvasProps {
  board: () => BoardDocument;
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
      (e) =>
        e.type === 'connector' &&
        ((e.fromId && sections.has(e.fromId)) || (e.toId && sections.has(e.toId))),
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
    if (
      props.session.commit(selected().map((e) => ({ op: 'update', id: e.id, patch }))) &&
      sticky &&
      patch.color
    )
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

function createLinkInput(
  viewport: Viewport,
  visible: () => BoardElements,
  gesture: () => Gesture | undefined,
) {
  const [source, writeSource] = createSignal<string | null>();
  const [origin, setOrigin] = createSignal<Anchor>();
  const [cursor, writeCursor] = createSignal<Point>();
  const [intent, setIntent] = createSignal<ReturnType<typeof linkIntent>>();
  function setSource(id?: string | null, at?: Point, action?: Gesture) {
    writeSource(id);
    setIntent(undefined);
    const box = getBox(visible(), id);
    const side = action?.type === 'link' ? action.side : undefined;
    setOrigin(
      side ? { side, offset: 0.5 } : box && at ? nearestPort(box, at, viewport.view().zoom) : at,
    );
    writeCursor(at);
  }
  function setCursor(at?: Point) {
    writeCursor(at);
    const id = source();
    if (id !== undefined && at)
      setIntent(
        linkIntent(
          visible(),
          id,
          at,
          viewport.screen(at),
          viewport.view().zoom,
          gesture(),
          intent()?.snap,
        ),
      );
  }
  return { source, setSource, origin, cursor, setCursor, intent };
}
function createConnectorPreview(
  viewport: Viewport,
  visible: () => BoardElements,
  gesture: () => Gesture | undefined,
) {
  const input = createLinkInput(viewport, visible, gesture);
  const { source, cursor, intent, origin } = input;
  const snap = createMemo((): Snap | undefined => {
    const action = gesture();
    if (action?.type === 'wire') {
      const target = action.draft?.snap;
      return target && sameBox(visible(), target.box) && getElement(visible(), action.line.id)
        ? target
        : undefined;
    }
    return intent()?.snap;
  });
  const snappedTarget = () => snap()?.box;
  const wire = createMemo(() => {
    const start = origin();
    const from =
      start && 'x' in start ? { ...start, width: 0, height: 0 } : getBox(visible(), source());
    const end = cursor();
    if (!from || !end) return undefined;
    const action = gesture();
    if (action?.type === 'link' && action.side && !intent()?.dragged) return undefined;
    const target = snappedTarget();
    const to = target ?? { ...end, width: 0, height: 0 };
    return curve(from, to, { fromAnchor: origin(), toAnchor: snap()?.port ?? end });
  });
  const snapRect = createMemo(() => toScreenRect(viewport, snappedTarget()));

  return {
    ...input,
    snap,
    snappedTarget,
    wire,
    snapRect,
  };
}

function createCanvasTools(
  props: CanvasProps,
  visible: () => BoardElements,
  setEditing: (element: BoardElement | undefined) => void,
  selection: ReturnType<typeof createCanvasSelection>,
  gesture: () => Gesture | undefined,
) {
  const elements = () => props.board().elements;
  const [tool, setTool] = createSignal<Tool>('select');
  const [kind, setKind] = createSignal<ShapeKind>('rounded');
  const link = createConnectorPreview(props.viewport, visible, gesture);

  function choose(next: Tool) {
    link.setSource(undefined);
    link.setCursor(undefined);
    setTool(next);
  }

  function insert(type: BoxElement['type'], at: Point) {
    const id = type + '_' + nanoid(10);
    if (
      selection.commit(buildInsertedBoxOps(elements(), id, type, kind(), at, props.stickyColor()))
    ) {
      choose('select');
      props.session.select([id]);
      setEditing(getElement(elements(), id));
    }
  }

  function connect(toId: string | null, at?: Point) {
    const fromId = link.source();
    if (fromId === undefined) return;
    const box = getBox(elements(), toId);
    const snap = link.snap();
    if ((snap && !sameBox(elements(), snap.box)) || (fromId && !getBox(elements(), fromId))) {
      props.session.setError('Target changed. Try again.');
      choose('select');
      return;
    }
    const toAnchor =
      snap?.port ?? (box && at ? nearestPort(box, at, props.viewport.view().zoom) : at);
    if (fromId !== toId || fromId === null) {
      const id = 'connector_' + nanoid(10);
      if (
        props.session.commit([
          {
            op: 'upsert',
            element: { id, type: 'connector', fromId, toId, fromAnchor: link.origin(), toAnchor },
          },
        ])
      ) {
        props.session.select([id]);
      }
    }
    choose('select');
  }

  return { ...link, tool, kind, setKind, choose, insert, connect };
}

function createWrap(
  props: CanvasProps,
  selection: ReturnType<typeof createCanvasSelection>,
  editor: ReturnType<typeof createEditor>,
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
    editor.setEditing(getElement(elements(), plan.frame.id));
  }

  return { wrap, startWrap, confirmWrap, setWrapId };
}
function createDisplay(elements: () => BoardElements, editor: ReturnType<typeof createEditor>) {
  const [hoveredWire, setHoveredWire] = createSignal<string>();
  const [gesture, setGesture] = createSignal<Gesture>();
  const [preview, setPreview] = createSignal<BoardElements>();
  const [marquee, setMarquee] = createSignal<Rect>();

  const visible = createMemo(() => {
    const draft = editor.draft();
    if (draft?.type === 'existing') return { ...elements(), [draft.item.id]: draft.item };
    const action = gesture();
    if (action?.type === 'wire' && action.draft) {
      const live = currentWire(elements(), action);
      if (live) return { ...elements(), [live.id]: { ...live, ...action.draft.patch } };
    }
    const activePreview = preview();
    return activePreview ? { ...elements(), ...activePreview } : elements();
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
  const editor = createEditor(props);
  const [hover, setHover] = createSignal<QuickRequest>();

  const display = createDisplay(elements, editor);
  const { visible, gesture } = display;
  const selection = createCanvasSelection(props, visible);
  const tools = createCanvasTools(props, visible, editor.setEditing, selection, gesture);
  const previewIds = { id: nanoid(12), lineId: nanoid(12) };
  const candidate = createMemo(() => {
    const drag = gesture();
    if (
      drag?.type === 'link' &&
      drag.side &&
      drag.box &&
      isCard(drag.box) &&
      !tools.snappedTarget()
    ) {
      const at = tools.intent()?.dragged ? tools.cursor() : undefined;
      return planQuick(
        elements(),
        { ...previewIds, originId: drag.box.id, side: drag.side, at },
        '',
      );
    }
    const req = hover();
    return !drag && req && req.originId === selection.single()?.id && !editor.editing()
      ? planQuick(elements(), req, '')
      : editor.next();
  });

  return {
    ...selection,
    ...display,
    stickyColor: props.stickyColor,
    ...tools,
    ...editor,
    ...createWrap(props, selection, editor),
    candidate,
    setHover,
    addNext() {
      const box = selection.single();
      if (box && isCard(box)) editor.beginQuick(quickRequest(box, 'e'));
    },
    space,
    setSpace,
  };
}

export type CanvasState = ReturnType<typeof createCanvasState>;
