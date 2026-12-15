import {
  getElement, isBox, type BoardElements, type BoxElement, type ColorToken, type ConnectorElement, type Point, type Size,
} from '../../shared';

export type Rect = Point & Size;
export const palette: Record<ColorToken, { fill: string; ink: string }> = {
  yellow: { fill: '#ffea89', ink: '#a77009' },
  blue: { fill: '#bfdfff', ink: '#2361be' },
  green: { fill: '#b1edcc', ink: '#178359' },
  pink: { fill: '#ffc4dc', ink: '#c73b7e' },
  purple: { fill: '#d6c6ff', ink: '#7342ce' },
  orange: { fill: '#ffc08e', ink: '#c55919' },
  gray: { fill: '#dfe3eb', ink: '#383d4e' },
  white: { fill: '#ffffff', ink: '#9399ab' },
};

export function bounds(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map(box => box.x));
  const y = Math.min(...boxes.map(box => box.y));
  return {
    x, y,
    width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y,
  };
}

export function center(box: Rect): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function curve(from: Rect, to: Rect) {
  const a = center(from);
  const b = center(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal = Math.abs(dx) - (from.width + to.width) / 2 >= Math.abs(dy) - (from.height + to.height) / 2;
  const sx = horizontal ? Math.sign(dx || 1) : 0;
  const sy = horizontal ? 0 : Math.sign(dy || 1);
  const start = { x: a.x + sx * from.width / 2, y: a.y + sy * from.height / 2 };
  const end = { x: b.x - sx * to.width / 2, y: b.y - sy * to.height / 2 };
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const span = Math.max(24, Math.abs(horizontal ? end.x - start.x : end.y - start.y) / 2);
  const path = `M${start.x},${start.y} C${start.x + sx * span},${start.y + sy * span} ${end.x - sx * span},${end.y - sy * span} ${end.x},${end.y}`;
  return { path, mid, start, end };
}

export function connection(elements: BoardElements, edge: ConnectorElement) {
  const from = getElement(elements, edge.fromId);
  const to = getElement(elements, edge.toId);
  if (from && to && isBox(from) && isBox(to)) return curve(from, to);
}

export function sectionAt(elements: BoardElements, point: Point, exclude = new Set<string>()) {
  return Object.values(elements)
    .filter((e): e is BoxElement => e.type === 'section' && !exclude.has(e.id)
      && point.x >= e.x && point.x <= e.x + e.width && point.y >= e.y && point.y <= e.y + e.height)
    .sort((a, b) => b.zIndex - a.zIndex)[0]?.id ?? null;
}
