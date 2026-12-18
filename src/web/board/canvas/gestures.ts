import {
  connectorBoxIds,
  estimateElementSize,
  getElement,
  isBox,
  translateConnectorPoints,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type ConnectorElement,
  type Point,
  type ShapeKind,
  type Size,
  type UpsertElementInput,
} from '../../../shared';
import {
  adopt,
  expanded,
  hasPointEndpoint,
  membershipOperations,
  outerParent,
  resize,
} from './actions';
import { bounds, connection, getBox, sectionAt, snapTarget, type Rect } from './geometry';
import { resolveShortcut, type Shortcut, type ShortcutKeyEvent, type Tool } from './shortcuts';

type GestureStart = { pointer: number; start: Point };

export type Gesture = GestureStart &
  (
    | { type: 'pan'; initial: Point & { zoom: number } }
    | { type: 'move'; boxes: BoxElement[]; connectors: ConnectorElement[] }
    | { type: 'resize'; box: BoxElement; corner: string }
    | { type: 'marquee'; keep: string[] }
    | { type: 'link'; box: BoxElement }
  );

export function computePinch(
  points: Iterable<Point>,
): { x: number; y: number; distance: number } | undefined {
  const [a, b] = points;
  if (!a || !b) return undefined;
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

export interface NudgeSession {
  readonly boxes: BoxElement[];
  readonly connectors: ConnectorElement[];
  readonly x: number;
  readonly y: number;
}

function collectMovableSelection(elements: BoardElements, selected: BoardElement[]) {
  const all = expanded(adopt(elements, selected), selected);
  return {
    boxes: all.filter(isBox),
    connectors: all.filter(hasPointEndpoint),
  };
}

export function stepNudgeSession(
  current: NudgeSession | undefined,
  elements: BoardElements,
  selected: BoardElement[],
  dx: number,
  dy: number,
): { session: NudgeSession; preview: BoardElements } {
  const base = current ?? {
    ...collectMovableSelection(elements, selected),
    x: 0,
    y: 0,
  };
  const session: NudgeSession = {
    boxes: base.boxes,
    connectors: base.connectors,
    x: base.x + dx,
    y: base.y + dy,
  };
  const preview: BoardElements = {};
  for (const e of session.boxes) {
    preview[e.id] = { ...e, x: e.x + session.x, y: e.y + session.y };
  }
  for (const c of session.connectors) {
    preview[c.id] = translateConnectorPoints(c, session.x, session.y);
  }
  return { session, preview };
}

export function computeCanvasSpacing(zoom: number): number {
  return zoom * 24 * 2 ** Math.max(0, Math.ceil(Math.log2(0.5 / zoom)));
}

export function computeCanvasCursor(
  gestureType: Gesture['type'] | undefined,
  space: boolean,
  tool: Tool,
): string {
  if (gestureType === 'pan') return 'grabbing';
  if (space || tool === 'hand') return 'grab';
  return tool === 'select' ? 'default' : 'crosshair';
}

export function computeSelectionWorldBounds(
  visible: BoardElements,
  selected: BoardElement[],
): Rect | undefined {
  const rects: Rect[] = [];
  for (const e of selected) {
    if (isBox(e)) {
      rects.push(e);
    } else {
      const line = connection(visible, e);
      if (line) rects.push({ ...line.mid, width: 0, height: 0 });
    }
  }
  return rects.length > 0 ? bounds(rects) : undefined;
}

export function collectSelectionZoomTargets(
  elements: BoardElements,
  selected: BoardElement[],
): BoardElements {
  const targets: BoardElements = {};
  for (const e of selected) {
    targets[e.id] = e;
    const refIds = e.type === 'connector' ? connectorBoxIds(e) : [];
    for (const id of refIds) {
      const box = getBox(elements, id);
      if (box) targets[id] = box;
    }
  }
  return targets;
}

function defaultInsertedBoxSize(type: BoxElement['type'], kind: ShapeKind): Size {
  if (type === 'section') return estimateElementSize('section', '');
  if (type === 'sticky') return { width: 192, height: 176 };
  if (type === 'shape') return { width: 180, height: kind === 'diamond' ? 140 : 104 };
  return { width: 180, height: 36 };
}

export function buildInsertedBoxOps(
  elements: BoardElements,
  id: string,
  type: BoxElement['type'],
  kind: ShapeKind,
  at: Point,
): BoardOperation[] {
  const size = defaultInsertedBoxSize(type, kind);
  const common = {
    id,
    ...size,
    x: Math.round(at.x - size.width / 2),
    y: Math.round(at.y - size.height / 2),
    sectionId: sectionAt(elements, at),
  };
  if (type === 'section') common.sectionId = outerParent(elements, common);
  const element: UpsertElementInput =
    type === 'section'
      ? { ...common, type, title: 'Section' }
      : type === 'shape'
        ? { ...common, type, text: '', shape: kind }
        : { ...common, type, text: '' };
  const contents = type === 'section' ? membershipOperations(elements, common) : [];
  return [{ op: 'upsert', element }, ...contents];
}

export interface PointerDownContext {
  pointerId: number;
  button: number;
  shiftKey: boolean;
  start: Point;
  at: Point;
  view: Point & { zoom: number };
  tool: Tool;
  space: boolean;
  sourceId: string | undefined;
  hitElementId: string | undefined;
  handle: string | undefined;
  singleBox: BoxElement | undefined;
  snappedTarget: BoxElement | undefined;
  elements: BoardElements;
  selection: string[];
}

export type PointerDownPlan =
  | { kind: 'pan'; gesture: Gesture }
  | { kind: 'connect'; fromId: string; toId: string }
  | { kind: 'clearSource' }
  | { kind: 'startLink'; boxId: string; at: Point; selectBox: boolean; gesture: Gesture }
  | { kind: 'insert'; boxType: BoxElement['type']; at: Point }
  | { kind: 'resize'; gesture: Gesture }
  | { kind: 'marquee'; clearSelection: boolean; gesture: Gesture }
  | { kind: 'selectionOnly'; nextSelection: string[] }
  | { kind: 'selectAndMove'; nextSelection?: string[]; gesture?: Gesture };

function resolveConnectorPointerDown(ctx: PointerDownContext, base: GestureStart): PointerDownPlan {
  if (ctx.sourceId) {
    const target = ctx.snappedTarget ?? getBox(ctx.elements, ctx.hitElementId);
    return target
      ? { kind: 'connect', fromId: ctx.sourceId, toId: target.id }
      : { kind: 'clearSource' };
  }
  const startBox =
    getBox(ctx.elements, ctx.hitElementId) ??
    snapTarget(ctx.elements, ctx.at, undefined, 24 / ctx.view.zoom);
  if (!startBox) return { kind: 'clearSource' };
  return {
    kind: 'startLink',
    boxId: startBox.id,
    at: ctx.at,
    selectBox: true,
    gesture: { ...base, type: 'link', box: startBox },
  };
}

function resolveSelectPointerDown(ctx: PointerDownContext, base: GestureStart): PointerDownPlan {
  if (ctx.handle && ctx.singleBox) {
    if (ctx.handle === 'link') {
      return {
        kind: 'startLink',
        boxId: ctx.singleBox.id,
        at: ctx.at,
        selectBox: false,
        gesture: { ...base, type: 'link', box: ctx.singleBox },
      };
    }
    return {
      kind: 'resize',
      gesture: { ...base, type: 'resize', box: ctx.singleBox, corner: ctx.handle },
    };
  }
  const item = ctx.hitElementId ? getElement(ctx.elements, ctx.hitElementId) : undefined;
  if (!item) {
    const keep = ctx.shiftKey ? ctx.selection : [];
    return {
      kind: 'marquee',
      clearSelection: !ctx.shiftKey,
      gesture: { ...base, type: 'marquee', keep },
    };
  }
  if (ctx.shiftKey) {
    const nextSelection = ctx.selection.includes(item.id)
      ? ctx.selection.filter((key) => key !== item.id)
      : [...ctx.selection, item.id];
    return { kind: 'selectionOnly', nextSelection };
  }
  const nextSelection = ctx.selection.includes(item.id) ? undefined : [item.id];
  if (!isBox(item)) return { kind: 'selectAndMove', nextSelection };
  const activeIds = nextSelection ?? ctx.selection;
  const activeSelected = activeIds.flatMap((id) => getElement(ctx.elements, id) ?? []);
  return {
    kind: 'selectAndMove',
    nextSelection,
    gesture: {
      ...base,
      type: 'move',
      ...collectMovableSelection(ctx.elements, activeSelected),
    },
  };
}

export function resolvePointerDownPlan(ctx: PointerDownContext): PointerDownPlan {
  const base = { start: ctx.start, pointer: ctx.pointerId };
  if (ctx.space || ctx.tool === 'hand' || ctx.button === 1) {
    return { kind: 'pan', gesture: { ...base, type: 'pan', initial: ctx.view } };
  }
  if (ctx.tool === 'connector') return resolveConnectorPointerDown(ctx, base);
  if (ctx.tool !== 'select') return { kind: 'insert', boxType: ctx.tool, at: ctx.at };
  return resolveSelectPointerDown(ctx, base);
}

export type GestureMovePlan =
  | { kind: 'noop' }
  | { kind: 'pan'; view: Point & { zoom: number } }
  | { kind: 'preview'; preview: BoardElements }
  | { kind: 'marquee'; rect: Rect; nextSelection?: string[] };

function isBoxInsideMarquee(box: BoxElement, a: Point, b: Point): boolean {
  if (box.type === 'section') {
    return box.x >= a.x && box.y >= a.y && box.x + box.width <= b.x && box.y + box.height <= b.y;
  }
  return box.x <= b.x && box.y <= b.y && box.x + box.width >= a.x && box.y + box.height >= a.y;
}

export function resolveGestureMovePlan(input: {
  action: Gesture;
  current: Point;
  zoom: number;
  hasActiveOverlay: boolean;
  toWorld: (p: Point) => Point;
  elements: BoardElements;
  selection: string[];
}): GestureMovePlan {
  const { action, current, zoom, hasActiveOverlay, toWorld, elements, selection } = input;
  const dx = current.x - action.start.x;
  const dy = current.y - action.start.y;
  if (action.type === 'pan') {
    return {
      kind: 'pan',
      view: { ...action.initial, x: action.initial.x + dx, y: action.initial.y + dy },
    };
  }
  if (!hasActiveOverlay && Math.hypot(dx, dy) < 3) return { kind: 'noop' };
  const delta = { x: Math.round(dx / zoom), y: Math.round(dy / zoom) };
  if (action.type === 'resize') {
    return {
      kind: 'preview',
      preview: { [action.box.id]: resize(action.box, action.corner, delta) },
    };
  }
  if (action.type === 'move') {
    const moved: BoardElements = {};
    for (const e of action.boxes) moved[e.id] = { ...e, x: e.x + delta.x, y: e.y + delta.y };
    for (const c of action.connectors) {
      moved[c.id] = translateConnectorPoints(c, delta.x, delta.y);
    }
    return { kind: 'preview', preview: moved };
  }
  if (action.type === 'marquee') {
    const rect = {
      x: Math.min(current.x, action.start.x),
      y: Math.min(current.y, action.start.y),
      width: Math.abs(dx),
      height: Math.abs(dy),
    };
    const a = toWorld(rect);
    const b = toWorld({ x: rect.x + rect.width, y: rect.y + rect.height });
    const ids = new Set(action.keep);
    for (const e of Object.values(elements).filter(isBox)) {
      if (isBoxInsideMarquee(e, a, b)) ids.add(e.id);
    }
    const changed = ids.size !== selection.length || selection.some((id) => !ids.has(id));
    return { kind: 'marquee', rect, nextSelection: changed ? [...ids] : undefined };
  }
  return { kind: 'noop' };
}

export type CanvasKeyIntent =
  | { kind: 'ignore'; flushNudge: boolean }
  | { kind: 'escape'; flushNudge: boolean }
  | { kind: 'shortcut'; flushNudge: boolean; shortcut: Shortcut; trackArrowKey?: string }
  | { kind: 'editSingle'; flushNudge: boolean; element: BoardElement }
  | { kind: 'deleteSelection'; flushNudge: boolean }
  | { kind: 'holdSpace'; flushNudge: boolean };

function resolvePlainKeyIntent(
  key: string,
  selected: BoardElement[],
  flushNudge: boolean,
): CanvasKeyIntent {
  const onlySelected = selected.length === 1 ? selected[0] : undefined;
  if (key === 'enter' && onlySelected) {
    return { kind: 'editSingle', flushNudge, element: onlySelected };
  }
  if (key === 'delete' || key === 'backspace') return { kind: 'deleteSelection', flushNudge };
  if (key === ' ') return { kind: 'holdSpace', flushNudge };
  return { kind: 'ignore', flushNudge };
}

export function resolveCanvasKeyIntent(input: {
  event: ShortcutKeyEvent;
  hasGesture: boolean;
  selected: BoardElement[];
  insideInspectorControl: boolean;
}): CanvasKeyIntent {
  const { event, hasGesture, selected, insideInspectorControl } = input;
  const key = event.key.toLowerCase();
  const shortcut = resolveShortcut(event);
  // Shift only changes the nudge step, and Escape discards an in-progress nudge via cancel().
  const flushNudge = shortcut?.type !== 'nudge' && key !== 'shift' && key !== 'escape';

  if ((key === 'enter' || key === ' ') && insideInspectorControl) {
    return { kind: 'ignore', flushNudge };
  }
  if (key === 'escape') return { kind: 'escape', flushNudge };
  if (hasGesture) return { kind: 'ignore', flushNudge };
  if (shortcut) {
    if (shortcut.type !== 'nudge') return { kind: 'shortcut', flushNudge, shortcut };
    return selected.some((e) => isBox(e) || hasPointEndpoint(e))
      ? { kind: 'shortcut', flushNudge, shortcut, trackArrowKey: key }
      : { kind: 'ignore', flushNudge };
  }
  if (event.metaKey || event.ctrlKey) return { kind: 'ignore', flushNudge };
  return resolvePlainKeyIntent(key, selected, flushNudge);
}

const WHEEL_ZOOM_SENSITIVITY = 0.008;
const WHEEL_ZOOM_KNEE = 24;
const WHEEL_ZOOM_EXCESS_RATIO = 0.25;
const WHEEL_ZOOM_MAX_DELTA = 60;

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  pageHeight: number;
}

export type WheelPlan = { kind: 'zoom'; factor: number } | { kind: 'pan'; dx: number; dy: number };

export function resolveWheelPlan(input: WheelInput): WheelPlan {
  const unit = input.deltaMode === 1 ? 16 : input.deltaMode === 2 ? input.pageHeight : 1;
  if (!input.ctrlKey && !input.metaKey) {
    return { kind: 'pan', dx: input.deltaX * unit, dy: input.deltaY * unit };
  }
  const delta = input.deltaY * unit;
  const magnitude = Math.abs(delta);
  const compressed =
    magnitude <= WHEEL_ZOOM_KNEE
      ? magnitude
      : WHEEL_ZOOM_KNEE + (magnitude - WHEEL_ZOOM_KNEE) * WHEEL_ZOOM_EXCESS_RATIO;
  const effective = Math.min(compressed, WHEEL_ZOOM_MAX_DELTA);
  const factor = Math.exp(-Math.sign(delta) * effective * WHEEL_ZOOM_SENSITIVITY);
  return { kind: 'zoom', factor };
}
