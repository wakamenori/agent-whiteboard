import {
  elementPlainText,
  getElement,
  isBox,
  LABEL_FONT_PX,
  measureText,
  routeBounds,
  type BoardElements,
  type Point,
  type Size,
} from '../../../shared';
import type { Session } from '../session';
import { bounds, center, connection, type Rect } from './geometry';
import type { ShortcutKeyEvent } from './shortcuts';

export interface View {
  x: number;
  y: number;
  zoom: number;
}

export type NavigationMode =
  | { kind: 'idle' }
  | { kind: 'search'; origin: View }
  | { kind: 'inspect'; origin: View; ids: string[] };

export interface SearchCursor {
  id?: string;
  index: number;
}

type ExternalChanges = NonNullable<ReturnType<Session['externalChanges']>>;

const INSETS = { top: 136, right: 24, bottom: 108, left: 24 };
const FOCUS_PADDING = 32;
const READABLE_ZOOM = 0.75;
const CONNECTOR_PADDING = 12;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function isFindShortcut(event: ShortcutKeyEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'f'
  );
}

export function originOf(mode: NavigationMode, view: View): View {
  return mode.kind === 'idle' ? view : mode.origin;
}

export function elementBounds(elements: BoardElements, id: string): Rect | undefined {
  const element = getElement(elements, id);
  if (!element) return undefined;
  if (isBox(element)) return element;
  const route = connection(elements, element);
  if (!route) return undefined;
  const box = routeBounds(route);
  return {
    x: box.x - CONNECTOR_PADDING,
    y: box.y - CONNECTOR_PADDING,
    width: box.width + CONNECTOR_PADDING * 2,
    height: box.height + CONNECTOR_PADDING * 2,
  };
}

export function unionBounds(elements: BoardElements, ids: readonly string[]): Rect | undefined {
  const rects = ids.flatMap((id) => elementBounds(elements, id) ?? []);
  return rects.length ? bounds(rects) : undefined;
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

export function findMatches(elements: BoardElements, query: string): string[] {
  const needle = normalize(query).trim();
  if (!needle) return [];
  return Object.values(elements)
    .flatMap((element) => {
      if (!normalize(elementPlainText(element)).includes(needle)) return [];
      const rect = elementBounds(elements, element.id);
      return rect ? [{ id: element.id, rect }] : [];
    })
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1))
    .map((match) => match.id);
}

export function activeIndex(matches: readonly string[], cursor: SearchCursor): number {
  return cursor.id === undefined ? -1 : matches.indexOf(cursor.id);
}

export function stepMatch(
  matches: readonly string[],
  cursor: SearchCursor,
  delta: 1 | -1,
): SearchCursor {
  const count = matches.length;
  if (!count) return { index: 0 };
  const at = activeIndex(matches, cursor);
  const raw = at >= 0 ? at + delta : delta > 0 ? cursor.index : cursor.index - 1;
  const index = ((raw % count) + count) % count;
  return { id: matches[index], index };
}

export function describeResults(
  query: string,
  matches: readonly string[],
  cursor: SearchCursor,
): string {
  if (!query.trim()) return '';
  if (!matches.length) return 'No results';
  const at = activeIndex(matches, cursor);
  return at >= 0 ? `${at + 1} of ${matches.length}` : plural(matches.length, 'result');
}

export function focusView(view: View, target: Rect, screen: Size): View {
  const width = Math.max(1, screen.width - INSETS.left - INSETS.right);
  const height = Math.max(1, screen.height - INSETS.top - INSETS.bottom);
  const fit = Math.min(
    Math.max(1, width - FOCUS_PADDING * 2) / Math.max(1, target.width),
    Math.max(1, height - FOCUS_PADDING * 2) / Math.max(1, target.height),
  );
  const zoom = Math.min(fit, Math.max(view.zoom, READABLE_ZOOM));
  if (zoom === view.zoom) {
    const left = target.x * zoom + view.x;
    const top = target.y * zoom + view.y;
    if (
      left >= INSETS.left &&
      top >= INSETS.top &&
      left + target.width * zoom <= INSETS.left + width &&
      top + target.height * zoom <= INSETS.top + height
    ) {
      return view;
    }
  }
  const middle = center(target);
  return {
    x: INSETS.left + width / 2 - middle.x * zoom,
    y: INSETS.top + height / 2 - middle.y * zoom,
    zoom,
  };
}

export interface WorldBoundsIndex {
  readonly rects: ReadonlyMap<string, Rect>;
  readonly all: Rect | undefined;
}

export const CULL_ELEMENT_THRESHOLD = 80;
const CULL_PAD_FACTOR = 1;
const CULL_SAFE_MARGIN = 0.25;
const CULL_MAX_RATIO = 4.5;
const ELEMENT_CULL_BLEED = 32;
const EDGE_LABEL_PAD_X = 32;
const EDGE_LABEL_PAD_Y = 16;

function rectsIntersect(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x - pad < b.x + b.width &&
    a.y - pad < b.y + b.height &&
    a.x + a.width + pad > b.x &&
    a.y + a.height + pad > b.y
  );
}

function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function padRectByRatio(rect: Rect, ratio: number): Rect {
  const padX = rect.width * ratio;
  const padY = rect.height * ratio;
  return {
    x: rect.x - padX,
    y: rect.y - padY,
    width: rect.width + padX * 2,
    height: rect.height + padY * 2,
  };
}

export function viewWorldRect(view: View, screen: Size): Rect {
  const zoom = Math.max(1e-6, view.zoom);
  return {
    x: -view.x / zoom,
    y: -view.y / zoom,
    width: Math.max(1, screen.width) / zoom,
    height: Math.max(1, screen.height) / zoom,
  };
}

function includeEdgeLabel(
  rect: Rect,
  label: string | undefined,
  labelPos: Point | undefined,
): Rect {
  if (!label || !labelPos) return rect;
  const measured = measureText(label, LABEL_FONT_PX);
  const width = measured.width + EDGE_LABEL_PAD_X;
  const height = measured.height + EDGE_LABEL_PAD_Y;
  const labelRect: Rect = {
    x: labelPos.x - width / 2,
    y: labelPos.y - height / 2,
    width,
    height,
  };
  return bounds([rect, labelRect]) ?? rect;
}

export function buildWorldBounds(
  elements: BoardElements,
  labelPositions?: Readonly<Record<string, Point>>,
): WorldBoundsIndex {
  const rects = new Map<string, Rect>();
  const list: Rect[] = [];
  for (const item of Object.values(elements)) {
    const base = elementBounds(elements, item.id);
    if (!base) continue;
    const rect =
      item.type === 'connector'
        ? includeEdgeLabel(base, item.label, labelPositions?.[item.id])
        : base;
    rects.set(item.id, rect);
    list.push(rect);
  }
  return { rects, all: list.length ? bounds(list) : undefined };
}

export function isViewEmptyForBounds(index: WorldBoundsIndex, view: View, screen: Size): boolean {
  if (!index.all) return false;
  const worldScreen = viewWorldRect(view, screen);
  if (!rectsIntersect(index.all, worldScreen)) return true;
  for (const rect of index.rects.values()) {
    if (rectsIntersect(rect, worldScreen)) return false;
  }
  return true;
}

export function isViewEmpty(elements: BoardElements, view: View, screen: Size): boolean {
  return isViewEmptyForBounds(buildWorldBounds(elements), view, screen);
}

export function resolveCullRect(
  prev: Rect | undefined,
  view: View,
  screen: Size,
  pinching: boolean,
): Rect {
  const worldScreen = viewWorldRect(view, screen);
  if (pinching && prev) {
    if (rectContains(prev, worldScreen)) return prev;
    const expanded = padRectByRatio(worldScreen, CULL_PAD_FACTOR);
    return bounds([prev, expanded]) ?? expanded;
  }
  if (
    prev &&
    rectContains(prev, padRectByRatio(worldScreen, CULL_SAFE_MARGIN)) &&
    prev.width <= worldScreen.width * CULL_MAX_RATIO &&
    prev.height <= worldScreen.height * CULL_MAX_RATIO
  ) {
    return prev;
  }
  return padRectByRatio(worldScreen, CULL_PAD_FACTOR);
}

export function selectMountedKeys(
  keys: readonly string[],
  index: WorldBoundsIndex,
  cullRect: Rect | undefined,
  pinned: ReadonlySet<string>,
): readonly string[] {
  if (!cullRect || keys.length <= CULL_ELEMENT_THRESHOLD) return keys;
  const mounted: string[] = [];
  for (const id of keys) {
    if (pinned.has(id)) {
      mounted.push(id);
      continue;
    }
    const rect = index.rects.get(id);
    if (!rect || rectsIntersect(rect, cullRect, ELEMENT_CULL_BLEED)) {
      mounted.push(id);
    }
  }
  return mounted;
}

export function summarizeExternalChanges(
  elements: BoardElements,
  changes: ExternalChanges,
): { ids: string[]; message: string } | undefined {
  const ids = changes.ids.filter((id) => elementBounds(elements, id));
  const { deleted } = changes;
  if (!ids.length && !deleted) return undefined;
  const message = !ids.length
    ? `${plural(deleted, 'item')} deleted externally`
    : deleted
      ? `${plural(ids.length, 'item')} changed and ${deleted} deleted externally`
      : `${plural(ids.length, 'item')} changed externally`;
  return { ids, message };
}

export function describeInspection(ids: readonly string[]): string {
  return `Viewing ${plural(ids.length, 'external change')}`;
}
