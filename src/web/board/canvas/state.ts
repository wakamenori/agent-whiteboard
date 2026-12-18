import { createMemo, createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isBox,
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
  setEditing: (element: BoardElement | undefined) => void,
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
      setEditing(getElement(elements(), id));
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

export function createCanvasState(props: CanvasProps) {
  const elements = () => props.board().elements;
  const [space, setSpace] = createSignal(false);
  const [editing, setEditing] = createSignal<BoardElement>();
  const [gesture, setGesture] = createSignal<Gesture>();
  const [preview, setPreview] = createSignal<BoardElements>();
  const [marquee, setMarquee] = createSignal<Rect>();

  const visible = createMemo(() => {
    const draft = editing();
    if (draft) return { ...elements(), [draft.id]: draft };
    const activePreview = preview();
    return activePreview ? { ...elements(), ...activePreview } : elements();
  });
  const keys = createMemo(() => Object.keys(visible()));
  const labelPositions = createMemo(() => resolveEdgeLabelPositions(visible()));

  function finish(value?: string) {
    const draft = editing();
    if (!draft) return;
    setEditing(undefined);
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
    ...createCanvasSelection(props, visible),
    ...createCanvasTools(props, visible, setEditing),
    space,
    setSpace,
    editing,
    setEditing,
    gesture,
    setGesture,
    preview,
    setPreview,
    marquee,
    setMarquee,
    visible,
    keys,
    labelPositions,
    finish,
  };
}

export type CanvasState = ReturnType<typeof createCanvasState>;
