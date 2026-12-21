import {
  estimateElementSize,
  getAncestorSectionIds,
  getDescendantIds,
  getElement,
  inCreationOrder,
  isBox,
  plainText,
  type BoardElement,
  type ColorToken,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ElementPatch,
  type Point,
  type ShapeKind,
  type Size,
  type UpsertElementInput,
} from '../../../shared';
import { center, sectionAt, type Rect } from './geometry';

export type Layout = 'LR' | 'TB' | 'grid';

export function content(element: BoardElement): string {
  switch (element.type) {
    case 'section':
      return element.title;
    case 'connector':
      return element.label ?? '';
    case 'sticky':
    case 'shape':
    case 'text':
      return plainText(element.text);
  }
}

export function editableTextField(element: BoardElement): 'title' | 'label' | 'text' | null {
  switch (element.type) {
    case 'section':
      return 'title';
    case 'connector':
      return 'label';
    case 'sticky':
    case 'shape':
    case 'text':
      return 'text';
  }
}

export function hasPointEndpoint(element: BoardElement): element is ConnectorElement {
  return (
    element.type === 'connector' && (element.start.kind === 'point' || element.end.kind === 'point')
  );
}

export function connectorFreePoints(start: ConnectorEndpoint, end: ConnectorEndpoint): Point[] {
  const points: Point[] = [];
  if (start.kind === 'point') points.push({ x: start.x, y: start.y });
  if (end.kind === 'point') points.push({ x: end.x, y: end.y });
  return points;
}

function pointInArea(point: Point, area: Rect): boolean {
  return (
    point.x >= area.x &&
    point.x <= area.x + area.width &&
    point.y >= area.y &&
    point.y <= area.y + area.height
  );
}

/** Deepest section enclosing every free point of a connector, or `null` when both endpoints are boxes. */
export function resolveConnectorSectionId(
  elements: BoardElements,
  start: ConnectorEndpoint,
  end: ConnectorEndpoint,
  exclude = new Set<string>(),
): string | null {
  const points = connectorFreePoints(start, end);
  if (points.length === 0) return null;
  const sections = Object.values(elements)
    .filter(
      (e): e is BoxElement =>
        e.type === 'section' && !exclude.has(e.id) && points.every((p) => pointInArea(p, e)),
    )
    .sort(
      (a, b) =>
        getAncestorSectionIds(elements, b.id).length -
          getAncestorSectionIds(elements, a.id).length ||
        a.width * a.height - b.width * b.height ||
        b.zIndex - a.zIndex,
    );
  return sections[0]?.id ?? null;
}

export function expanded(elements: BoardElements, items: BoardElement[]) {
  const ids = new Set(
    items.flatMap((e) =>
      e.type === 'section' ? [e.id, ...getDescendantIds(elements, e.id)] : [e.id],
    ),
  );
  return Object.values(elements).filter((e) => ids.has(e.id));
}

type Area = Rect & Pick<BoxElement, 'id' | 'sectionId'>;

const encloses = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** The closest parent that the section does not enclose. A section started inside another one may outgrow it. */
export function outerParent(elements: BoardElements, section: Area): string | null {
  let id = section.sectionId ?? null;
  while (id) {
    const parent = getElement(elements, id);
    if (!parent || !isBox(parent) || !encloses(section, parent)) break;
    id = parent.sectionId ?? null;
  }
  return id;
}

/** Elements fully inside a section that share its parent. Contents of inner sections stay with those sections. */
function enclosed(elements: BoardElements, section: Area): BoardElement[] {
  const parent = section.sectionId ?? null;
  return Object.values(elements).filter((e) => {
    if (e.id === section.id || (e.sectionId ?? null) !== parent) return false;
    if (isBox(e)) return encloses(section, e);
    if (!hasPointEndpoint(e)) return false;
    return connectorFreePoints(e.start, e.end).every((p) => pointInArea(p, section));
  });
}

/** Treats everything the given sections enclose as their contents, even if it was never assigned to them. */
export function adopt(elements: BoardElements, items: BoardElement[]): BoardElements {
  const result = { ...elements };
  // Inner sections claim their contents before the sections around them do.
  const sections = items
    .filter(isBox)
    .filter((e) => e.type === 'section')
    .sort((a, b) => a.width * a.height - b.width * b.height);
  for (const { id } of sections) {
    const current = getElement(result, id);
    if (!current || !isBox(current)) continue;
    const section = { ...current, sectionId: outerParent(result, current) };
    result[id] = section;
    for (const e of enclosed(result, section)) result[e.id] = { ...e, sectionId: id };
  }
  return result;
}

/** Updates what belongs to a section after its area was created or changed. */
export function membershipOperations(elements: BoardElements, section: Area): BoardOperation[] {
  const left = Object.values(elements).filter((e) => {
    if (e.sectionId !== section.id) return false;
    if (isBox(e)) return !pointInArea(center(e), section);
    if (!hasPointEndpoint(e)) return false;
    return connectorFreePoints(e.start, e.end).some((p) => !pointInArea(p, section));
  });
  return [
    ...enclosed(elements, section).map((e): BoardOperation => ({
      op: 'update',
      id: e.id,
      patch: { sectionId: section.id },
    })),
    ...left.map((e): BoardOperation => ({
      op: 'update',
      id: e.id,
      patch: { sectionId: section.sectionId ?? null },
    })),
  ];
}

function allocateCopyId(prefix: string, used: Set<string>, nextId?: () => string): string {
  if (nextId) {
    const id = `${prefix}_${nextId()}`;
    used.add(id);
    return id;
  }
  let seq = 1;
  while (used.has(`${prefix}_copy_${seq}`)) seq += 1;
  const id = `${prefix}_copy_${seq}`;
  used.add(id);
  return id;
}

function duplicateEndpoint(
  endpoint: ConnectorEndpoint,
  copies: ReadonlyMap<string, string>,
  offset: number,
): ConnectorEndpoint {
  if (endpoint.kind === 'point') {
    return { kind: 'point', x: endpoint.x + offset, y: endpoint.y + offset };
  }
  return { ...endpoint, id: copies.get(endpoint.id) ?? endpoint.id };
}

export function connectsWithin(
  edge: BoardElement,
  ids: { has(id: string): boolean },
): edge is ConnectorElement {
  return (
    edge.type === 'connector' &&
    edge.start.kind === 'box' &&
    edge.end.kind === 'box' &&
    ids.has(edge.start.id) &&
    ids.has(edge.end.id)
  );
}
export function duplicate(elements: BoardElements, items: BoardElement[], nextId?: () => string) {
  const adopted = adopt(elements, items);
  const originals = expanded(adopted, items);
  const used = new Set(Object.keys(adopted));
  const copies = new Map(originals.map((e) => [e.id, allocateCopyId(e.type, used, nextId)]));
  for (const e of Object.values(adopted)) {
    if (connectsWithin(e, copies) && !copies.has(e.id)) {
      originals.push(e);
      copies.set(e.id, allocateCopyId('connector', used, nextId));
    }
  }
  const operations = inCreationOrder(adopted, originals).flatMap((e): BoardOperation[] => {
    const id = copies.get(e.id);
    if (!id) return [];
    const sectionId = e.sectionId ? (copies.get(e.sectionId) ?? e.sectionId) : null;
    const common = { id, sectionId, zIndex: undefined };
    return [
      {
        op: 'upsert',
        element:
          e.type === 'connector'
            ? {
                ...e,
                ...common,
                start: duplicateEndpoint(e.start, copies, 28),
                ...(e.waypoint ? { waypoint: { x: e.waypoint.x + 28, y: e.waypoint.y + 28 } } : {}),
                end: duplicateEndpoint(e.end, copies, 28),
              }
            : { ...e, ...common, x: e.x + 28, y: e.y + 28 },
      },
    ];
  });
  return {
    operations,
    ids: items.flatMap((item) => {
      const id = copies.get(item.id);
      return id ? [id] : [];
    }),
  };
}

export function arrange(
  elements: BoardElements,
  items: BoardElement[],
  mode: Layout,
): BoardOperation[] {
  const op =
    mode === 'grid'
      ? ({ op: 'layout', mode } as const)
      : ({ op: 'layout', mode: 'flow', direction: mode } as const);
  if (!items.length) return [op];
  if (items.length === 1 && items[0]?.type === 'section')
    return [{ ...op, sectionId: items[0].id }];
  const ids = new Set(items.map((e) => e.id));
  const groups = new Map<string | null, string[]>();
  for (const e of items.filter(isBox)) {
    if (getAncestorSectionIds(elements, e.id).some((id) => ids.has(id))) continue;
    const key = e.sectionId ?? null;
    const group = groups.get(key);
    if (group) group.push(e.id);
    else groups.set(key, [e.id]);
  }
  return Array.from(groups.values(), (elementIds) => ({ ...op, elementIds }));
}

export function resize(box: BoxElement, handle: string, delta: Point): BoxElement {
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  const width = west || east ? Math.max(32, box.width + (west ? -delta.x : delta.x)) : box.width;
  const height =
    north || south ? Math.max(28, box.height + (north ? -delta.y : delta.y)) : box.height;
  return {
    ...box,
    width,
    height,
    x: box.x + (west ? box.width - width : 0),
    y: box.y + (north ? box.height - height : 0),
  };
}

export function connectorMovementPatch(
  before: ConnectorElement,
  after: ConnectorElement,
): ElementPatch {
  const patch: ElementPatch = {};
  for (const field of ['start', 'end'] as const) {
    const from = before[field],
      to = after[field];
    if (from.kind === 'point' && to.kind === 'point' && (from.x !== to.x || from.y !== to.y))
      patch[field] = to;
  }
  if (
    before.waypoint &&
    after.waypoint &&
    (before.waypoint.x !== after.waypoint.x || before.waypoint.y !== after.waypoint.y)
  )
    patch.waypoint = after.waypoint;
  return patch;
}

function movedConnectorOperations(
  elements: BoardElements,
  moved: BoardElements,
  moving: Set<string>,
): BoardOperation[] {
  const operations: BoardOperation[] = [];
  for (const e of Object.values(moved)) {
    if (e.type !== 'connector') continue;
    const current = getElement(elements, e.id);
    if (!current || current.type !== 'connector') continue;
    const patch = connectorMovementPatch(current, e);
    const movesWithParent = !!e.sectionId && moving.has(e.sectionId);
    const nextSectionId =
      movesWithParent || !hasPointEndpoint(e)
        ? (e.sectionId ?? null)
        : resolveConnectorSectionId(elements, e.start, e.end, moving);
    if (nextSectionId !== (current.sectionId ?? null)) patch.sectionId = nextSectionId;
    if (Object.keys(patch).length) {
      operations.push({ op: 'update', id: e.id, patch });
    }
  }
  return operations;
}

export function moveOperations(
  elements: BoardElements,
  moved: BoardElements,
  resizing: boolean,
): BoardOperation[] {
  const moving = new Set(Object.keys(moved));
  const operations: BoardOperation[] = [];
  const depth = (e: BoxElement) => getAncestorSectionIds(moved, e.id).length;
  // Parents go first, so that a section leaves one it used to be in before taking it in.
  for (const e of Object.values(moved)
    .filter(isBox)
    .sort((a, b) => depth(a) - depth(b))) {
    const current = getElement(elements, e.id);
    if (!current || !isBox(current)) continue;
    const { x, y, width, height } = e;
    const patch: Partial<Rect> & { sectionId?: string | null } = resizing
      ? { x, y, width, height }
      : { x, y };
    const movesWithParent = !!e.sectionId && moving.has(e.sectionId);
    let sectionId =
      resizing || movesWithParent ? (e.sectionId ?? null) : sectionAt(elements, center(e), moving);
    if (e.type === 'section' && !movesWithParent)
      sectionId = outerParent(elements, { ...e, sectionId });
    if (sectionId !== (current.sectionId ?? null)) patch.sectionId = sectionId;
    operations.push({ op: 'update', id: e.id, patch });
    if (e.type === 'section' && !movesWithParent) {
      // Contents that move along keep their place in the section, so only the others can join or leave it.
      const others = Object.fromEntries(Object.entries(elements).filter(([id]) => !moving.has(id)));
      operations.push(...membershipOperations(others, { ...e, sectionId }));
    }
  }
  operations.push(...movedConnectorOperations(elements, moved, moving));
  return operations;
}

export function defaultInsertedBoxSize(type: BoxElement['type'], kind: ShapeKind): Size {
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
  stickyColor?: ColorToken,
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
        : {
            ...common,
            type,
            text: '',
            ...(type === 'sticky' && stickyColor ? { color: stickyColor } : {}),
          };
  const contents = type === 'section' ? membershipOperations(elements, common) : [];
  return [{ op: 'upsert', element }, ...contents];
}
