import { describe, expect, it } from 'vitest';
import {
  buildWorldBounds,
  CULL_ELEMENT_THRESHOLD,
  describeInspection,
  describeResults,
  elementBounds,
  findMatches,
  focusView,
  isFindShortcut,
  isViewEmpty,
  isViewEmptyForBounds,
  originOf,
  resolveCullRect,
  selectMountedKeys,
  stepMatch,
  summarizeExternalChanges,
  unionBounds,
  type View,
} from '../../src/web/board/canvas/navigation';
import { boardWith, connector, section, sticky } from '../shared/helpers';

const SCREEN = { width: 1200, height: 800 };
const at = (x: number, y: number, text: string) => ({ x, y, width: 100, height: 80, text });

describe('search results', () => {
  const board = boardWith(
    section('frame', { x: 0, y: 1000, width: 600, height: 400, title: '審査フロー' }),
    sticky('right', at(400, 0, '一次審査')),
    sticky('left', at(0, 0, '一次審査')),
    sticky('below', at(200, 300, 'ＡＢＣ 審査\n手順')),
    sticky('other', at(800, 0, 'Plan')),
    sticky('a', at(0, 600, 'A')),
    sticky('b', at(400, 600, 'B')),
    connector('ab', 'a', 'b', { label: '審査待ち' }),
  ).elements;

  it('finds card text, section titles and connector labels in reading order', () => {
    expect(findMatches(board, '審査')).toEqual(['left', 'right', 'below', 'ab', 'frame']);
  });

  it('keeps same-text cards as separate results', () => {
    expect(findMatches(board, '一次審査')).toEqual(['left', 'right']);
  });

  it('matches full-width, case and line breaks the way they read', () => {
    expect(findMatches(board, 'abc')).toEqual(['below']);
    expect(findMatches(board, '審査 手順')).toEqual(['below']);
    expect(findMatches(board, 'plan')).toEqual(['other']);
  });

  it('returns nothing for a blank query or a missing word', () => {
    expect(findMatches(board, '   ')).toEqual([]);
    expect(findMatches(board, '承認')).toEqual([]);
  });

  it('skips a connector that no longer has both ends', () => {
    const dangling = { ...board };
    delete dangling.b;
    expect(findMatches(dangling, '審査待ち')).toEqual([]);
  });

  it('gives a connector-only result the bounds of its path', () => {
    const rect = elementBounds(board, 'ab');
    expect(rect).toBeDefined();
    expect(rect?.x).toBeLessThanOrEqual(100);
    expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeGreaterThanOrEqual(400);
    expect(rect?.height).toBeGreaterThan(0);
    expect(unionBounds(board, ['ab', 'missing'])).toEqual(rect);
    expect(unionBounds(board, ['missing'])).toBeUndefined();
  });
});

describe('stepping through results', () => {
  const matches = ['a', 'b', 'c'];

  it('starts at either end and wraps around', () => {
    expect(stepMatch(matches, { index: 0 }, 1)).toEqual({ id: 'a', index: 0 });
    expect(stepMatch(matches, { index: 0 }, -1)).toEqual({ id: 'c', index: 2 });
    expect(stepMatch(matches, { id: 'c', index: 2 }, 1)).toEqual({ id: 'a', index: 0 });
  });

  it('keeps its place when the current result is deleted', () => {
    const remaining = ['a', 'c'];
    expect(stepMatch(remaining, { id: 'b', index: 1 }, 1)).toEqual({ id: 'c', index: 1 });
    expect(stepMatch(remaining, { id: 'b', index: 1 }, -1)).toEqual({ id: 'a', index: 0 });
  });

  it('does nothing without results', () => {
    expect(stepMatch([], { id: 'a', index: 0 }, 1)).toEqual({ index: 0 });
  });

  it('describes the count and the current position', () => {
    expect(describeResults(' ', [], { index: 0 })).toBe('');
    expect(describeResults('x', [], { index: 0 })).toBe('No results');
    expect(describeResults('x', ['a'], { index: 0 })).toBe('1 result');
    expect(describeResults('x', matches, { index: 0 })).toBe('3 results');
    expect(describeResults('x', matches, { id: 'b', index: 1 })).toBe('2 of 3');
    expect(describeResults('x', matches, { id: 'gone', index: 1 })).toBe('3 results');
  });
});

describe('moving the view to a result', () => {
  const card = { x: 0, y: 0, width: 100, height: 80 };

  it('leaves the view alone when the result is already readable on screen', () => {
    const view: View = { x: 500, y: 300, zoom: 1 };
    expect(focusView(view, card, SCREEN)).toBe(view);
    const close: View = { x: 500, y: 300, zoom: 2 };
    expect(focusView(close, card, SCREEN)).toBe(close);
  });

  it('centers an off-screen result without changing a readable zoom', () => {
    const next = focusView({ x: -5000, y: 0, zoom: 1.5 }, card, SCREEN);
    expect(next.zoom).toBe(1.5);
    expect(next.x + 50 * 1.5).toBeCloseTo(600);
    expect(next.y + 40 * 1.5).toBeCloseTo((136 + 800 - 108) / 2);
  });

  it('zooms in from an overview so the result can be read', () => {
    expect(focusView({ x: 500, y: 300, zoom: 0.1 }, card, SCREEN).zoom).toBe(0.75);
  });

  it('zooms out until a large result fits', () => {
    const wide = { x: 0, y: 0, width: 4000, height: 200 };
    const next = focusView({ x: 0, y: 0, zoom: 1 }, wide, SCREEN);
    expect(next.zoom).toBeLessThan(1);
    expect(next.x).toBeGreaterThanOrEqual(24);
    expect(next.x + 4000 * next.zoom).toBeLessThanOrEqual(SCREEN.width - 24);
  });
});

describe('temporary modes', () => {
  const start: View = { x: 1, y: 2, zoom: 1 };
  const elsewhere: View = { x: 900, y: 900, zoom: 0.5 };

  it('returns to where the first temporary mode started', () => {
    expect(originOf({ kind: 'idle' }, start)).toBe(start);
    expect(originOf({ kind: 'search', origin: start }, elsewhere)).toBe(start);
    expect(originOf({ kind: 'inspect', origin: start, ids: [] }, elsewhere)).toBe(start);
  });

  it('claims only plain Cmd or Ctrl F', () => {
    const key = { key: 'f', code: 'KeyF', shiftKey: false, altKey: false };
    expect(isFindShortcut({ ...key, metaKey: true, ctrlKey: false })).toBe(true);
    expect(isFindShortcut({ ...key, key: 'F', metaKey: false, ctrlKey: true })).toBe(true);
    expect(isFindShortcut({ ...key, metaKey: false, ctrlKey: false })).toBe(false);
    expect(isFindShortcut({ ...key, metaKey: true, ctrlKey: false, shiftKey: true })).toBe(false);
    expect(isFindShortcut({ ...key, metaKey: true, ctrlKey: false, altKey: true })).toBe(false);
  });
});

describe('empty view', () => {
  const board = boardWith(sticky('far', at(5000, 5000, 'far'))).elements;

  it('offers a way back only when the board has content outside the screen', () => {
    expect(isViewEmpty(board, { x: 0, y: 0, zoom: 1 }, SCREEN)).toBe(true);
    expect(isViewEmpty(board, { x: -4900, y: -4900, zoom: 1 }, SCREEN)).toBe(false);
    expect(isViewEmpty({}, { x: 0, y: 0, zoom: 1 }, SCREEN)).toBe(false);
  });
});

describe('external change notice', () => {
  const { gone: _gone, ...board } = boardWith(
    sticky('a', at(0, 0, 'A')),
    sticky('b', at(400, 0, 'B')),
    sticky('gone', at(800, 0, 'Gone')),
    connector('ab', 'a', 'b'),
    connector('loose', 'a', 'gone'),
  ).elements;

  it('counts changed items that can be shown and deleted ones', () => {
    expect(summarizeExternalChanges(board, { ids: ['a', 'ab'], deleted: 0 })).toEqual({
      ids: ['a', 'ab'],
      message: '2 items changed externally',
    });
    expect(summarizeExternalChanges(board, { ids: ['b'], deleted: 2 })?.message).toBe(
      '1 item changed and 2 deleted externally',
    );
  });

  it('shows only the count when everything changed was deleted', () => {
    expect(summarizeExternalChanges(board, { ids: ['loose', 'missing'], deleted: 1 })).toEqual({
      ids: [],
      message: '1 item deleted externally',
    });
    expect(summarizeExternalChanges(board, { ids: ['missing'], deleted: 0 })).toBeUndefined();
  });

  it('labels the inspection', () => {
    expect(describeInspection(['a'])).toBe('Viewing 1 external change');
    expect(describeInspection(['a', 'b'])).toBe('Viewing 2 external changes');
  });
});

describe('viewport culling and world bounds index', () => {
  it('reuses the buffered cull window across small pans and shrinks after zooming in', () => {
    const initial = resolveCullRect(undefined, { x: 0, y: 0, zoom: 1 }, SCREEN, false);
    expect(initial).toEqual({ x: -1200, y: -800, width: 3600, height: 2400 });

    // Small pan stays inside the safe inner margin and reuses the same rect reference.
    expect(resolveCullRect(initial, { x: -200, y: -100, zoom: 1 }, SCREEN, false)).toBe(initial);

    // During a pinch, zooming in never shrinks or unmounts.
    expect(resolveCullRect(initial, { x: 0, y: 0, zoom: 4 }, SCREEN, true)).toBe(initial);

    // Zooming way out past the buffer during a pinch expands by union without dropping prior area.
    const expanded = resolveCullRect(initial, { x: 0, y: 0, zoom: 0.1 }, SCREEN, true);
    expect(expanded.x).toBeLessThanOrEqual(initial.x);
    expect(expanded.x + expanded.width).toBeGreaterThanOrEqual(initial.x + initial.width);

    // Once settled at high zoom, the oversized window shrinks to the current overscan budget.
    const shrunk = resolveCullRect(expanded, { x: 0, y: 0, zoom: 2 }, SCREEN, false);
    expect(shrunk.width).toBeLessThan(expanded.width);
    expect(shrunk).toEqual({ x: -600, y: -400, width: 1800, height: 1200 });
  });

  it('culls only large boards while keeping visible and pinned elements mounted', () => {
    const count = CULL_ELEMENT_THRESHOLD + 20;
    const stickies = Array.from({ length: count }, (_, i) =>
      sticky(`s${i}`, at(i * 500, 0, `Card ${i}`)),
    );
    const elements = boardWith(...stickies).elements;
    const keys = Object.keys(elements);
    const index = buildWorldBounds(elements);
    const cullRect = resolveCullRect(undefined, { x: 0, y: 0, zoom: 1 }, SCREEN, false);
    const farId = `s${count - 1}`;

    const mounted = selectMountedKeys(keys, index, cullRect, new Set([farId]));
    expect(mounted.length).toBeLessThan(keys.length);
    expect(mounted).toContain('s0');
    expect(mounted).toContain(farId);
    expect(mounted).not.toContain(`s${count - 2}`);
    expect(isViewEmptyForBounds(index, { x: 0, y: 0, zoom: 1 }, SCREEN)).toBe(false);
    expect(isViewEmptyForBounds(index, { x: 5000, y: 5000, zoom: 1 }, SCREEN)).toBe(true);
  });

  it('keeps all keys mounted when below the threshold or in capture mode', () => {
    const elements = boardWith(sticky('a', at(0, 0, 'A')), sticky('b', at(99999, 0, 'B'))).elements;
    const keys = Object.keys(elements);
    const index = buildWorldBounds(elements);
    const cullRect = resolveCullRect(undefined, { x: 0, y: 0, zoom: 1 }, SCREEN, false);

    expect(selectMountedKeys(keys, index, cullRect, new Set())).toBe(keys);
    expect(selectMountedKeys(keys, index, undefined, new Set())).toBe(keys);
  });

  it('expands connector culling bounds for long and multiline edge labels', () => {
    const count = CULL_ELEMENT_THRESHOLD + 5;
    const filler = Array.from({ length: count }, (_, i) =>
      sticky(`f${i}`, at(9000 + i * 200, 9000, `F${i}`)),
    );
    const longLabel = `${'very long connector label '.repeat(8)}\nline 2\nline 3\nline 4\nline 5`;
    const elements = boardWith(
      ...filler,
      sticky('a', at(-1600, 0, 'A')),
      sticky('b', at(-1500, 0, 'B')),
      connector('edge', 'a', 'b', { label: longLabel }),
    ).elements;
    const keys = Object.keys(elements);
    const index = buildWorldBounds(elements, { edge: { x: -1550, y: 40 } });
    // Cull rect starts at x = -1200; the route ends at x = -1500, but the long label extends past -1200.
    const cullRect = { x: -1200, y: -800, width: 3600, height: 2400 };
    expect(selectMountedKeys(keys, index, cullRect, new Set())).toContain('edge');
  });
});
