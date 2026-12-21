import type { Point, Rect } from './geometry';

export const ELBOW_STUB = 24;

export interface Terminals {
  start: Point;
  end: Point;
  startNormal: Point;
  endNormal: Point;
  from: Rect;
  to: Rect;
}

const swapPoint = (p: Point): Point => ({ x: p.y, y: p.x });
const swapRect = (r: Rect): Rect => ({ x: r.y, y: r.x, width: r.height, height: r.width });

function swapResolved(r: Terminals): Terminals {
  return {
    start: swapPoint(r.start),
    end: swapPoint(r.end),
    startNormal: swapPoint(r.startNormal),
    endNormal: swapPoint(r.endNormal),
    from: swapRect(r.from),
    to: swapRect(r.to),
  };
}

function clearSpan(value: number, min: number, size: number, dir: number): number {
  if (size <= 0 || value < min || value > min + size) return value;
  return dir > 0 ? Math.max(value, min + size + ELBOW_STUB) : Math.min(value, min - ELBOW_STUB);
}

function wrapChannel(
  mid: number,
  aMin: number,
  aSize: number,
  bMin: number,
  bSize: number,
): number {
  const hitsA = aSize > 0 && mid >= aMin && mid <= aMin + aSize;
  const hitsB = bSize > 0 && mid >= bMin && mid <= bMin + bSize;
  return hitsA || hitsB ? Math.min(aMin, bMin) - ELBOW_STUB : mid;
}

function horizontalOppositeElbow(r: Terminals): Point[] {
  const { start, end, startNormal: nStart, endNormal: nEnd, from, to } = r;
  if ((end.x - start.x) * nStart.x > 0) {
    const midX = (start.x + end.x) / 2;
    return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
  }
  const sOut = { x: start.x + nStart.x * ELBOW_STUB, y: start.y };
  const eOut = { x: end.x + nEnd.x * ELBOW_STUB, y: end.y };
  const midY = wrapChannel((start.y + end.y) / 2, from.y, from.height, to.y, to.height);
  return [start, sOut, { x: sOut.x, y: midY }, { x: eOut.x, y: midY }, eOut, end];
}

function horizontalPerpendicularElbow(r: Terminals): Point[] {
  const { start, end, startNormal: nStart, endNormal: nEnd, from, to } = r;
  if ((end.x - start.x) * nStart.x >= ELBOW_STUB && (start.y - end.y) * nEnd.y >= ELBOW_STUB) {
    return [start, { x: end.x, y: start.y }, end];
  }
  const turnX = clearSpan(start.x + nStart.x * ELBOW_STUB, to.x, to.width, nStart.x);
  const turnY = clearSpan(end.y + nEnd.y * ELBOW_STUB, from.y, from.height, nEnd.y);
  return [start, { x: turnX, y: start.y }, { x: turnX, y: turnY }, { x: end.x, y: turnY }, end];
}

function horizontalSameSideElbow(r: Terminals): Point[] {
  const { start, end, startNormal: nStart } = r;
  const x =
    nStart.x < 0 ? Math.min(start.x, end.x) - ELBOW_STUB : Math.max(start.x, end.x) + ELBOW_STUB;
  return [start, { x, y: start.y }, { x, y: end.y }, end];
}

export function elbowPoints(resolved: Terminals): Point[] {
  const { startNormal: nStart, endNormal: nEnd } = resolved;
  const vertical = nStart.x === 0;
  const input = vertical ? swapResolved(resolved) : resolved;
  let pts: Point[];
  if (nStart.x === nEnd.x && nStart.y === nEnd.y) {
    pts = horizontalSameSideElbow(input);
  } else if (nStart.x === -nEnd.x && nStart.y === -nEnd.y) {
    pts = horizontalOppositeElbow(input);
  } else {
    pts = horizontalPerpendicularElbow(input);
  }
  return vertical ? pts.map(swapPoint) : pts;
}
