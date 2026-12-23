import { segmentAt, type Point, type EdgeRoute } from '../../../shared';
import { estimateLabelSize } from './geometry';

const HANDLE_HALF_WIDTH = 14;
const ENDPOINT_CLEARANCE = 30;

function avoidLabel(at: number, start: number, end: number, center: number, radius: number) {
  if (Math.abs(at - center) >= radius) return at;
  const before = center - radius;
  const after = center + radius;
  if (before < start) return after <= end ? after : undefined;
  if (after > end) return before;
  return at <= center ? before : after;
}

export function segmentHandles(
  route: EdgeRoute,
  zoom: number,
  label: string | undefined,
  position: Point | undefined,
) {
  const clearance = HANDLE_HALF_WIDTH / zoom;
  const endpoint = ENDPOINT_CLEARANCE / zoom;
  const size = label && position ? estimateLabelSize(label) : undefined;
  const labelRadius = size && { x: size.width / 2 + clearance, y: size.height / 2 + clearance };
  return route.points.flatMap((_, index) => {
    const segment = segmentAt(route, index);
    if (!segment) return [];
    const { axis, along, a, b } = segment;
    const vertical = axis === 'x';
    const min = Math.min(a[along], b[along]);
    const max = Math.max(a[along], b[along]);
    const center = (min + max) / 2;
    const from = index === 0 ? endpoint : clearance;
    const to = index === route.points.length - 2 ? endpoint : clearance;
    const forward = a[along] < b[along];
    const start = min + (forward ? from : to);
    const end = max - (forward ? to : from);
    if (start > end) return [];
    const preferred = Math.max(start, Math.min(end, center));
    const at =
      position && labelRadius && Math.abs(a[axis] - position[axis]) <= labelRadius[axis]
        ? avoidLabel(preferred, start, end, position[along], labelRadius[along])
        : preferred;
    if (at === undefined) return [];
    return [
      {
        index,
        vertical,
        point: { ...a, [along]: at },
        length: (max - min) * zoom,
        offset: (min - at) * zoom,
      },
    ];
  });
}
