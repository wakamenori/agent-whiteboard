import { getElement, isBox, type BoardElements, type Size } from '../../../shared';
import type { Session } from '../session';
import { content } from './actions';
import { bounds, center, connection, type Rect } from './geometry';
import type { ShortcutKeyEvent } from './shortcuts';

export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** Search and change inspection are temporary. `origin` is the view Escape returns to. */
export type NavigationMode =
  | { kind: 'idle' }
  | { kind: 'search'; origin: View }
  | { kind: 'inspect'; origin: View; ids: string[] };

export interface SearchCursor {
  id?: string;
  /** Where `id` last sat in the results, so stepping keeps its place after `id` disappears. */
  index: number;
}

type ExternalChanges = NonNullable<ReturnType<Session['externalChanges']>>;

/** Screen space left for content by the top bar, the search panel and the toolbar. */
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

/** Nested temporary modes return to where the first one started. */
export function originOf(mode: NavigationMode, view: View): View {
  return mode.kind === 'idle' ? view : mode.origin;
}

/** World bounds of a box, or of a connector's curve. */
export function elementBounds(elements: BoardElements, id: string): Rect | undefined {
  const element = getElement(elements, id);
  if (!element) return undefined;
  if (isBox(element)) return element;
  const route = connection(elements, element);
  if (!route) return undefined;
  const curve = route.extent;
  return {
    x: curve.x - CONNECTOR_PADDING,
    y: curve.y - CONNECTOR_PADDING,
    width: curve.width + CONNECTOR_PADDING * 2,
    height: curve.height + CONNECTOR_PADDING * 2,
  };
}

export function unionBounds(elements: BoardElements, ids: readonly string[]): Rect | undefined {
  const rects = ids.flatMap((id) => elementBounds(elements, id) ?? []);
  return rects.length ? bounds(rects) : undefined;
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

/** Ids whose text, section title or connector label contains `query`, top to bottom, then left to right. */
export function findMatches(elements: BoardElements, query: string): string[] {
  const needle = normalize(query).trim();
  if (!needle) return [];
  return Object.values(elements)
    .flatMap((element) => {
      if (!normalize(content(element)).includes(needle)) return [];
      const rect = elementBounds(elements, element.id);
      return rect ? [{ id: element.id, rect }] : [];
    })
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1))
    .map((match) => match.id);
}

export function activeIndex(matches: readonly string[], cursor: SearchCursor): number {
  return cursor.id === undefined ? -1 : matches.indexOf(cursor.id);
}

/**
 * Moves to the next or previous result. A fresh cursor starts at either end. When the
 * current result has gone, its successor now holds its index, so "next" lands there.
 */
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

/**
 * The view that shows `target`. Keeps the view when the target is already inside the
 * safe area at a readable zoom. Otherwise centers it, zooming in to a readable level
 * or out until it fits.
 */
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

/** True when the board has objects but none of them reaches into the screen. */
export function isViewEmpty(elements: BoardElements, view: View, screen: Size): boolean {
  let hasContent = false;
  for (const item of Object.values(elements)) {
    const element = elementBounds(elements, item.id);
    if (!element) continue;
    hasContent = true;
    const left = element.x * view.zoom + view.x;
    const top = element.y * view.zoom + view.y;
    if (
      left < screen.width &&
      top < screen.height &&
      left + element.width * view.zoom > 0 &&
      top + element.height * view.zoom > 0
    ) {
      return false;
    }
  }
  return hasContent;
}

/** The notice for changes made outside this tab. `ids` are the changed items still on the board. */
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
