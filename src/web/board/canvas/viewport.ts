import { revealDelta } from './organize';
import { createSignal, onCleanup } from 'solid-js';
import { elementsWorldBounds, type BoardElements, type Point } from '../../../shared';
import { center, type Rect } from './geometry';

const limit = (zoom: number) => Math.min(5, Math.max(0.02, zoom));
const screenCenter = () => ({ x: innerWidth / 2, y: innerHeight / 2 });

function parseFiniteParam(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

export function parseCaptureRect(search: string): Rect | undefined {
  const params = new URLSearchParams(search);
  if (params.get('capture') !== '1') return undefined;
  const x = parseFiniteParam(params, 'x');
  const y = parseFiniteParam(params, 'y');
  const width = parseFiniteParam(params, 'w');
  const height = parseFiniteParam(params, 'h');
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

const PINCH_SETTLE_MS = 150;
// Re-anchor a <100% layout only if a pinch magnifies past 2x, keeping frame 1 layout-free
// while preventing device-pixel hairlines from magnifying into bars.
const PINCH_REANCHOR_RATIO = 2;

interface PinchState {
  readonly outlineZoom: number;
  readonly layoutZoom: number;
}

function nextPinchState(
  current: PinchState | undefined,
  startZoom: number,
  nextZoom: number,
): PinchState {
  const base = current ?? { outlineZoom: startZoom, layoutZoom: startZoom };
  const layoutZoom =
    base.layoutZoom < 1 && nextZoom / base.layoutZoom > PINCH_REANCHOR_RATIO
      ? Math.min(1, nextZoom * PINCH_REANCHOR_RATIO)
      : base.layoutZoom;
  return current && layoutZoom === base.layoutZoom
    ? current
    : { outlineZoom: base.outlineZoom, layoutZoom };
}

function createViewportZoom(
  view: () => Point & { zoom: number },
  setView: (next: Point & { zoom: number }) => void,
  world: (point: Point) => Point,
) {
  const [pinch, setPinch] = createSignal<PinchState>();
  let pinchTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(pinchTimer));
  const pinching = () => pinch() !== undefined;
  const outlineZoom = () => pinch()?.outlineZoom ?? view().zoom;
  const layoutZoom = () => pinch()?.layoutZoom ?? view().zoom;

  function applyZoom(factor: number, at: Point): number {
    const origin = world(at);
    const zoom = limit(view().zoom * factor);
    setView({ x: at.x - origin.x * zoom, y: at.y - origin.y * zoom, zoom });
    return zoom;
  }

  function zoomBy(factor: number, at = screenCenter()) {
    applyZoom(factor, at);
  }

  function pinchZoomBy(factor: number, at = screenCenter()) {
    const current = pinch();
    const startZoom = view().zoom;
    const zoom = applyZoom(factor, at);
    const next = nextPinchState(current, startZoom, zoom);
    if (next !== current) setPinch(next);
    clearTimeout(pinchTimer);
    pinchTimer = setTimeout(() => setPinch(undefined), PINCH_SETTLE_MS);
  }
  return { layoutZoom, outlineZoom, pinching, zoomBy, pinchZoomBy };
}

export function createViewport() {
  const [view, setView] = createSignal({ ...screenCenter(), zoom: 1 });
  const world = (p: Point) => ({
    x: (p.x - view().x) / view().zoom,
    y: (p.y - view().y) / view().zoom,
  });
  const screen = (p: Point) => ({
    x: p.x * view().zoom + view().x,
    y: p.y * view().zoom + view().y,
  });

  function fitRect(rect: Rect) {
    const middle = screenCenter();
    const origin = center(rect);
    const zoom = limit(Math.min(innerWidth / rect.width, innerHeight / rect.height));
    setView({ x: middle.x - origin.x * zoom, y: middle.y - origin.y * zoom, zoom });
  }

  function fit(elements: BoardElements, maxZoom = 1) {
    const rect = elementsWorldBounds(elements, Object.values(elements));
    const middle = screenCenter();
    if (!rect) {
      setView({ ...middle, zoom: 1 });
      return;
    }
    const origin = center(rect);
    const zoom = limit(
      Math.min(
        maxZoom,
        Math.max(80, innerWidth - 130) / Math.max(1, rect.width),
        Math.max(80, innerHeight - 230) / Math.max(1, rect.height),
      ),
    );
    setView({ x: middle.x - origin.x * zoom, y: middle.y - origin.y * zoom, zoom });
  }

  function reveal(rect: Rect) {
    const pos = screen(rect);
    const zoom = view().zoom;
    const x = revealDelta(pos.x, pos.x + rect.width * zoom, 24, innerWidth - 24);
    const y = revealDelta(
      pos.y,
      pos.y + rect.height * zoom,
      innerWidth <= 720 ? 132 : 86,
      innerHeight - 108,
    );
    if (x || y) setView((v) => ({ ...v, x: v.x + x, y: v.y + y }));
  }
  return {
    view,
    setView,
    world,
    screen,
    fit,
    fitRect,
    reveal,
    ...createViewportZoom(view, setView, world),
  };
}

export type Viewport = ReturnType<typeof createViewport>;
