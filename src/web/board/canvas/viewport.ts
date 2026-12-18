import { createSignal } from 'solid-js';
import { type BoardElements, type Point } from '../../../shared';
import { revealDelta } from './organize';
import { drawingBounds, bounds, center, type Rect } from './geometry';

const limit = (zoom: number) => Math.min(5, Math.max(0.02, zoom));
const screenCenter = () => ({ x: innerWidth / 2, y: innerHeight / 2 });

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

  function fit(elements: BoardElements, maxZoom = 1) {
    const boxes = drawingBounds(elements);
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
  return { view, setView, world, screen, zoomBy, fit, reveal };
}

export type Viewport = ReturnType<typeof createViewport>;
