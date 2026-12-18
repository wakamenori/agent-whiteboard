import { createMemo, createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isBox,
  isRichTextElement,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ConnectorEndpoint,
  type ElementPatch,
  type Point,
  type ShapeKind,
} from '../../../shared';
import type { Session } from '../session';
import {
  buildInsertedBoxOps,
  content,
  editableTextField,
  resolveConnectorSectionId,
} from './actions';
import {
  resolveEdgeLabelPositions,
  routeConnectorEndpoints,
  snapTarget,
  type Rect,
} from './geometry';
import { computeSelectionWorldBounds, type Gesture } from './gestures';
import type { Tool } from './shortcuts';
import type { Viewport } from './viewport';

export interface CanvasProps {
  board: () => BoardDocument;
  session: Session;
  viewport: Viewport;
  capture?: boolean;
}

function toScreenRect(viewport: Viewport, box: Rect | undefined) {
  if (!box) return undefined;
  const { zoom } = viewport.view();
  return { ...viewport.screen(box), width: box.width * zoom, height: box.height * zoom };
}

function createCanvasSelection(props: CanvasProps, visible: () => BoardElements) {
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
    if (items.length) props.session.commit(items.map((e) => ({ op: 'delete', id: e.id })));
  };
  const update = (patch: ElementPatch) => {
    props.session.commit(selected().map((e) => ({ op: 'update', id: e.id, patch })));
  };

  return { selected, single, selectionRect, remove, update };
}

function createConnectorPreview(viewport: Viewport, visible: () => BoardElements) {
  const [source, setSource] = createSignal<ConnectorEndpoint>();
  const [cursor, setCursor] = createSignal<Point>();

  const snappedTarget = createMemo(() => {
    const from = source();
    const end = cursor();
    if (!from || !end) return undefined;
    const excludeId = from.kind === 'box' ? from.id : undefined;
    return snapTarget(visible(), end, excludeId, 32 / viewport.view().zoom);
  });
  const wire = createMemo(() => {
    const from = source();
    const end = cursor();
    if (!from || !end) return undefined;
    const target = snappedTarget();
    const to: ConnectorEndpoint = target
      ? { kind: 'box', id: target.id }
      : { kind: 'point', x: end.x, y: end.y };
    const routing = from.kind === 'point' && to.kind === 'point' ? 'straight' : 'curved';
    return routeConnectorEndpoints(visible(), from, to, routing);
  });
  const snapRect = createMemo(() => toScreenRect(viewport, snappedTarget()));

  return { source, setSource, setCursor, snappedTarget, wire, snapRect };
}

function createCanvasTools(
  props: CanvasProps,
  visible: () => BoardElements,
  startEditing: (element: BoardElement | undefined) => void,
) {
  const elements = () => props.board().elements;
  const [tool, setTool] = createSignal<Tool>('select');
  const [kind, setKind] = createSignal<ShapeKind>('rounded');
  const link = createConnectorPreview(props.viewport, visible);

  function choose(next: Tool) {
    link.setSource(undefined);
    link.setCursor(undefined);
    setTool(next);
  }

  function insert(type: BoxElement['type'], at: Point) {
    const id = type + '_' + nanoid(10);
    if (props.session.commit(buildInsertedBoxOps(elements(), id, type, kind(), at))) {
      choose('select');
      props.session.select([id]);
      startEditing(getElement(elements(), id));
    }
  }

  function connect(start: ConnectorEndpoint, end: ConnectorEndpoint) {
    const sameBox = start.kind === 'box' && end.kind === 'box' && start.id === end.id;
    if (!sameBox) {
      const id = 'connector_' + nanoid(10);
      const sectionId = resolveConnectorSectionId(elements(), start, end);
      const routing = start.kind === 'point' && end.kind === 'point' ? 'straight' : undefined;
      if (
        props.session.commit([
          {
            op: 'upsert',
            element: {
              id,
              type: 'connector',
              start,
              end,
              ...(routing ? { routing } : {}),
              sectionId,
            },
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
    setPlainEditing(element);
  }

  function finish(value?: string) {
    const draft = plainEditing();
    if (!draft) return;
    setPlainEditing(undefined);
    if (value === undefined || content(draft) === value) return;
    if (!getElement(elements(), draft.id)) {
      props.session.setError('This item was deleted during editing.');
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

export function createCanvasState(props: CanvasProps) {
  const elements = () => props.board().elements;
  const [space, setSpace] = createSignal(false);
  const [gesture, setGesture] = createSignal<Gesture>();
  const [preview, setPreview] = createSignal<BoardElements>();
  const [marquee, setMarquee] = createSignal<Rect>();
  const edit = createCanvasEditing(props);

  const visible = createMemo(() => {
    const base = elements();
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
    ...createCanvasSelection(props, visible),
    ...createCanvasTools(props, visible, edit.startEditing),
    ...edit,
    space,
    setSpace,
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

export type CanvasState = ReturnType<typeof createCanvasState>;
