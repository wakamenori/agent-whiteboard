import type { EdgeRoute } from './geometry';
import { ELBOW_STUB, type Terminals } from './elbow';
import { MAX_ELBOW_SEGMENTS, type ConnectorWaypoint } from './schema';

type ElbowWaypoint = Extract<ConnectorWaypoint, { axis: string }>;
type Axis = ElbowWaypoint['axis'];
const perpendicular = (axis: Axis) => (axis === 'x' ? 'y' : 'x');
const axisAt = (axis: Axis, index: number) => (index % 2 === 0 ? axis : perpendicular(axis));

export function segmentAt(route: EdgeRoute, index: number) {
  const a = route.points[index];
  const b = route.points[index + 1];
  if (!a || !b) return;
  const axis = a.x === b.x ? 'x' : 'y';
  const along = perpendicular(axis);
  return { axis, along, a, b, index } as const;
}

export function sameWaypoint(a?: ConnectorWaypoint, b?: ConnectorWaypoint) {
  if (!a || !b) return a === b;
  if ('x' in a) return 'x' in b && a.x === b.x && a.y === b.y;
  return (
    'axis' in b &&
    a.axis === b.axis &&
    a.values.length === b.values.length &&
    a.values.every((value, i) => value === b.values[i])
  );
}

export function translateWaypoint(bend: ConnectorWaypoint, dx: number, dy: number) {
  if ('x' in bend) return { x: bend.x + dx, y: bend.y + dy };
  const values = bend.values.map((v, i) => v + (axisAt(bend.axis, i) === 'x' ? dx : dy));
  return { axis: bend.axis, values };
}

export function manualElbow(r: Terminals, bend: ElbowWaypoint) {
  const { start, end, startNormal, endNormal } = r;
  const { axis, values } = bend;
  const last = axisAt(axis, values.length - 1);
  const firstValue = values[0];
  const lastValue = values.at(-1);
  if (
    firstValue === undefined ||
    lastValue === undefined ||
    (firstValue - start[axis]) * startNormal[axis] <= 0 ||
    (lastValue - end[last]) * endNormal[last] <= 0
  )
    return;
  const points = [start];
  let corner = start;
  for (const [i, value] of values.entries()) {
    corner = { ...corner, [axisAt(axis, i)]: value };
    points.push(corner);
  }
  points.push({ ...end, [last]: lastValue }, end);
  return points;
}

function keepOutside(target: number, current: number, anchor: number) {
  const gap = current - anchor;
  const sign = Math.sign(gap);
  const limit = Math.min(ELBOW_STUB, Math.abs(gap));
  return (target - anchor) * sign < limit ? anchor + sign * limit : target;
}

function encodeSegments(route: EdgeRoute, index: number, firstAxis: Axis) {
  const values: number[] = [];
  const last = route.points.length - 2;
  let valueIndex = -1;
  let movedIndex = index;
  for (let i = 1; i <= last; i++) {
    const segment = segmentAt(route, i);
    if (!segment) return;
    // A reversal hides a zero-length perpendicular segment in the simplified route.
    if (segment.axis !== axisAt(firstAxis, values.length)) {
      values.push(segment.a[segment.along]);
      if (i === index) movedIndex++;
    }
    if (i === index) valueIndex = values.length;
    if (i < last) values.push(segment.a[segment.axis]);
  }
  return { values, valueIndex, movedIndex };
}

export function moveElbowSegment(route: EdgeRoute, index: number, delta: number) {
  const segment = segmentAt(route, index);
  const first = segmentAt(route, 0);
  if (!segment || !first || delta === 0) return;

  const { a, b, axis, along } = segment;
  const last = route.points.length - 2;
  const encoded = encodeSegments(route, index, first.along);
  if (!encoded) return;
  const { values, valueIndex, movedIndex } = encoded;
  const waypoint = { axis: first.along, values };
  let target = a[axis] + delta;

  if (index > 0 && index < last) {
    if (valueIndex === 0) target = keepOutside(target, a[axis], route.start[axis]);
    if (valueIndex === values.length - 1) target = keepOutside(target, a[axis], route.end[axis]);
    if (target === a[axis]) return;
    values[valueIndex] = target;
  } else {
    const span = b[along] - a[along];
    const stub = Math.sign(span) * Math.min(ELBOW_STUB, Math.abs(span) / 4);
    if (index === 0) values.unshift(a[along] + stub, target);
    else values.push(target);
    if (index === last) values.push(b[along] - stub);
  }

  if (values.length > MAX_ELBOW_SEGMENTS) return;
  return { waypoint, movedIndex: index === 0 ? 2 : movedIndex };
}
