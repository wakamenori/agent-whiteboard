import { createSignal } from 'solid-js';
import { isBox, type BoardElements, type Point } from '../../../shared';
import { bounds, center, type Rect } from './geometry';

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

  function zoomBy(factor: number, at = screenCenter()) {
    const origin = world(at);
    const zoom = limit(view().zoom * factor);
    setView({ x: at.x - origin.x * zoom, y: at.y - origin.y * zoom, zoom });
  }

  function fitRect(rect: Rect) {
    const middle = screenCenter();
    const origin = center(rect);
    const zoom = limit(Math.min(innerWidth / rect.width, innerHeight / rect.height));
    setView({ x: middle.x - origin.x * zoom, y: middle.y - origin.y * zoom, zoom });
  }

  function fit(elements: BoardElements, maxZoom = 1) {
    const boxes = Object.values(elements).filter(isBox);
    const middle = screenCenter();
    if (!boxes.length) {
      setView({ ...middle, zoom: 1 });
      return;
    }
    const rect = bounds(boxes);
    const origin = center(rect);
    const zoom = limit(
      Math.min(
        maxZoom,
        Math.max(80, innerWidth - 130) / rect.width,
        Math.max(80, innerHeight - 230) / rect.height,
      ),
    );
    setView({ x: middle.x - origin.x * zoom, y: middle.y - origin.y * zoom, zoom });
  }

  return { view, setView, world, screen, zoomBy, fit, fitRect };
}

export type Viewport = ReturnType<typeof createViewport>;
