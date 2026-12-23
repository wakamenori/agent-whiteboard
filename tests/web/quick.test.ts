import { createViewport } from '../../src/web/board/canvas/viewport';
import fc from 'fast-check';
import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  createBoardDocument,
  type AnchorSide,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type RichText,
  type SectionElement,
  type ShapeElement,
  type StickyElement,
} from '../../src/shared';
import { createQuickEditor, quickRequest } from '../../src/web/board/canvas/editor';
import {
  planQuick,
  shouldCommitQuick,
  type QuickPlan,
  type QuickRequest,
} from '../../src/web/board/canvas/quick';

const NOW = '2026-12-18T00:00:00.000Z';

const sticky = (id: string, x: number, y: number, extra: Partial<StickyElement> = {}) =>
  ({
    id,
    type: 'sticky',
    x,
    y,
    width: 192,
    height: 176,
    color: 'pink',
    sectionId: null,
    zIndex: 1,
    text: id,
    ...extra,
  }) satisfies StickyElement;

const shape = (id: string, x: number, y: number, extra: Partial<ShapeElement> = {}) =>
  ({
    id,
    type: 'shape',
    shape: 'rounded',
    x,
    y,
    width: 180,
    height: 104,
    color: 'teal',
    sectionId: null,
    zIndex: 2,
    text: id,
    ...extra,
  }) satisfies ShapeElement;

const section = (id: string, rect: Pick<BoxElement, 'x' | 'y' | 'width' | 'height'>) =>
  ({
    id,
    type: 'section',
    ...rect,
    color: 'white',
    sectionId: null,
    zIndex: -999_999,
    title: id,
  }) satisfies SectionElement;

const board = (...items: BoardElement[]): BoardElements =>
  Object.fromEntries(items.map((e) => [e.id, e]));

const ask = (
  originId: string,
  side: AnchorSide,
  extra: Partial<QuickRequest> = {},
): QuickRequest => ({
  originId,
  side,
  id: 'next',
  lineId: 'line',
  ...extra,
});

function plan(elements: BoardElements, request: QuickRequest, text: RichText = ''): QuickPlan {
  const result = planQuick(elements, request, text);
  if (!result) throw new Error('expected a plan');
  return result;
}

const doc = (elements: BoardElements): BoardDocument => ({
  ...createBoardDocument({ title: 'Quick' }, NOW, 'board_quick'),
  elements,
});

function apply(elements: BoardElements, operations: BoardOperation[]): BoardElements {
  const input = ApplyOperationsInputSchema.parse({ operations });
  return applyOperations(doc(elements), input.operations, NOW).board.elements;
}

const commit = (elements: BoardElements, { operations }: QuickPlan) => apply(elements, operations);

const inside = (outer: BoxElement, inner: BoxElement) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

it('keeps an explicitly placed empty card but skips blank continuation drafts', () => {
  const next = ask('a', 'right');
  expect(shouldCommitQuick({ ...next, at: { x: 0, y: 0 } }, '')).toBe(true);
  expect(shouldCommitQuick(next, '')).toBe(false);
  expect(shouldCommitQuick(next, '  ')).toBe(false);
  expect(shouldCommitQuick(next, [{ list: 'bullet', runs: [] }])).toBe(false);
  expect(shouldCommitQuick(next, '次の案')).toBe(true);
  expect(shouldCommitQuick(next, [{ runs: [{ text: 'Bold', bold: true }] }])).toBe(true);
});

describe('planQuick', () => {
  it('continues a sticky to the right without a connector, labels or properties', () => {
    const elements = board(sticky('a', 0, 0, { labelIds: ['l1'], properties: { p1: 3 } }));
    const result = plan(elements, ask('a', 'right'), 'Next idea');

    expect(result.box).toEqual(sticky('next', 216, 0, { text: 'Next idea', zIndex: 2 }));
    expect(result.operations.map(({ op }) => op)).toEqual(['upsert']);
    expect(result.expanded).toEqual([]);
    expect(commit(board(sticky('a', 0, 0)), result).next).toEqual(result.box);
  });

  it('keeps rich text formatting in the saved card', () => {
    const elements = board(sticky('a', 0, 0));
    const text: RichText = [
      { runs: [{ text: 'Plan', bold: true }, ' ahead'] },
      { list: 'bullet', runs: ['first'] },
    ];
    const result = plan(elements, ask('a', 'right'), text);

    expect(result.box.text).toEqual(text);
    expect(commit(elements, result).next).toEqual(result.box);
  });

  it('carries the origin styles and font size, which the size estimate follows', () => {
    const styled = shape('a', 0, 0, {
      fillStyle: 'soft',
      borderStyle: 'dashed',
      borderColor: 'red-bold',
      textAlign: 'left',
      fontSize: 'xl',
    });
    const elements = board(styled);
    const result = plan(elements, ask('a', 'right'), '大きな文字の続き');

    expect(result.box).toMatchObject({
      fillStyle: 'soft',
      borderStyle: 'dashed',
      borderColor: 'red-bold',
      textAlign: 'left',
      fontSize: 'xl',
    });
    const small = plan(board({ ...styled, fontSize: 'sm' }), ask('a', 'right'), '大きな文字の続き');
    expect(result.box.height).toBeGreaterThan(small.box.height);
    expect(commit(elements, result).next).toEqual(result.box);
  });

  it('plans an empty card so the caller can show it before typing starts', () => {
    expect(plan(board(sticky('a', 0, 0)), ask('a', 'bottom')).box).toMatchObject({
      text: '',
      x: 0,
      y: 200,
    });
  });

  it.each([
    ['right', { x: 252, y: 0 }],
    ['left', { x: -252, y: 0 }],
    ['bottom', { x: 0, y: 176 }],
    ['top', { x: 0, y: -176 }],
  ] as const)('connects a shape continued to the %s from that side', (side, position) => {
    const elements = board(shape('a', 0, 0));
    const result = plan(elements, ask('a', side), 'Step');

    expect(result.box).toMatchObject({
      ...position,
      type: 'shape',
      shape: 'rounded',
      color: 'teal',
    });
    const committed = commit(elements, result);
    expect(committed.next).toEqual(result.box);
    expect(committed.line).toMatchObject({
      type: 'connector',
      routing: 'elbow',
      start: { kind: 'box', id: 'a', side },
      end: { kind: 'box', id: 'next' },
    });
  });

  it('uses the requested shape kind, which a sticky ignores', () => {
    const diamond = plan(board(shape('a', 0, 0)), ask('a', 'right', { shape: 'diamond' })).box;
    expect(diamond).toMatchObject({ type: 'shape', shape: 'diamond', width: 180 });
    expect(diamond.y + diamond.height / 2).toBe(52);

    const note = plan(board(sticky('a', 0, 0)), ask('a', 'right', { shape: 'diamond' })).box;
    expect(note.type).toBe('sticky');
    expect(note).not.toHaveProperty('shape');
  });

  it('keeps the width and grows taller to fit the text, centered on the origin', () => {
    const elements = board(sticky('a', 0, 0));
    const text = '長い本文が入る付箋。'.repeat(12);
    const result = plan(elements, ask('a', 'right'), text);

    expect(result.box.width).toBe(192);
    expect(result.box.height).toBeGreaterThan(176);
    expect(result.box.y + result.box.height / 2).toBe(88);
    expect(commit(elements, result).next).toEqual(result.box);
  });

  it('slides along the side past cards in the way, trying below before above', () => {
    const first = board(shape('a', 0, 0), shape('b', 252, 0));
    const below = plan(first, ask('a', 'right')).box;
    expect(below).toMatchObject({ x: 252, y: 128 });

    const second = board(...Object.values(first), shape('c', 252, 128));
    expect(plan(second, ask('a', 'right')).box).toMatchObject({ x: 252, y: -128 });
  });

  it('slides past a section that does not hold the origin', () => {
    const blocked = board(
      shape('a', 0, 0),
      section('s', { x: 240, y: -100, width: 400, height: 300 }),
    );
    expect(plan(blocked, ask('a', 'right')).box).toMatchObject({ x: 252, y: 224 });
  });

  it('keeps the parent section and grows every section around the card', () => {
    const outer = section('outer', { x: 0, y: 0, width: 500, height: 400 });
    const inner = {
      ...section('inner', { x: 24, y: 56, width: 440, height: 300 }),
      sectionId: 'outer',
      zIndex: -999_998,
    };
    const origin = sticky('a', 48, 112, { sectionId: 'inner' });
    const elements = board(outer, inner, origin);
    const result = plan(elements, ask('a', 'right'));

    expect(result.box).toMatchObject({ x: 264, y: 112, sectionId: 'inner' });
    expect(result.expanded.map(({ id }) => id)).toEqual(['inner', 'outer']);
    expect(result.operations.slice(1)).toEqual([
      { op: 'update', id: 'inner', patch: { width: 456 } },
      { op: 'update', id: 'outer', patch: { width: 504 } },
    ]);
    const committed = commit(elements, result);
    expect(committed.next).toEqual(result.box);
    for (const grown of result.expanded) {
      expect(committed[grown.id]).toEqual(grown);
      expect(inside(grown, result.box)).toBe(true);
    }
  });

  it('centers a dropped card on the point, connects even a sticky, and joins the section there', () => {
    const target = section('s', { x: 500, y: 0, width: 400, height: 300 });
    const elements = board(sticky('a', 0, 0), target, sticky('b', 600, 60));
    const result = plan(elements, ask('a', 'right', { at: { x: 700, y: 150 } }));

    expect(result.box).toMatchObject({ x: 604, y: 62, sectionId: 's' });
    expect(result.expanded).toEqual([]);
    expect(commit(elements, result).line).toMatchObject({
      start: { kind: 'box', id: 'a', side: 'right' },
      end: { kind: 'box', id: 'next' },
    });

    const nearEdge = plan(elements, ask('a', 'right', { at: { x: 880, y: 150 } }));
    expect(nearEdge.operations).toContainEqual({ op: 'update', id: 's', patch: { width: 500 } });
    expect(commit(elements, nearEdge).s).toEqual(nearEdge.expanded[0]);
  });

  it('returns nothing for a missing or non-card origin, or for an id in use', () => {
    const elements = board(
      sticky('a', 0, 0),
      section('s', { x: 0, y: 300, width: 400, height: 300 }),
    );
    expect(planQuick(elements, ask('missing', 'right'), '')).toBeUndefined();
    expect(planQuick(elements, ask('s', 'right'), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'right', { id: 's' }), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'right', { lineId: 'a' }), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'right', { lineId: 'next' }), '')).toBeUndefined();
  });

  it('never lands on or beside another box and always sits next to the origin', () => {
    const rect = fc.record({
      x: fc.integer({ min: -700, max: 700 }),
      y: fc.integer({ min: -700, max: 700 }),
      width: fc.integer({ min: 20, max: 400 }),
      height: fc.integer({ min: 20, max: 400 }),
    });
    fc.assert(
      fc.property(
        fc.array(rect, { maxLength: 30 }),
        fc.constantFrom<AnchorSide>('top', 'right', 'bottom', 'left'),
        fc.boolean(),
        (rects, side, isShape) => {
          const origin = isShape ? shape('a', 0, 0) : sticky('a', 0, 0);
          const others = rects.map((r, i) => sticky(`o${i}`, r.x, r.y, r));
          const { box } = plan(board(origin, ...others), ask('a', side));
          const gap = isShape ? 72 : 24;
          const edge = {
            right: box.x - (origin.x + origin.width),
            left: origin.x - (box.x + box.width),
            bottom: box.y - (origin.y + origin.height),
            top: origin.y - (box.y + box.height),
          }[side];
          expect(edge).toBe(gap);
          for (const other of others) {
            const clear =
              box.x >= other.x + other.width + 24 ||
              other.x >= box.x + box.width + 24 ||
              box.y >= other.y + other.height + 24 ||
              other.y >= box.y + box.height + 24;
            expect(clear).toBe(true);
          }
        },
      ),
    );
  });
});

function setup(initial: BoardElements, accept = true) {
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 800);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const [current, setCurrent] = createSignal(doc(initial));
  const viewport = createViewport();
  viewport.setView({ x: 0, y: 0, zoom: 1 });
  const recovered: string[] = [];
  const selected: string[][] = [];
  const session = {
    commit(operations: BoardOperation[]) {
      if (!accept) return false;
      setCurrent((d) => ({ ...d, elements: apply(d.elements, operations) }));
      flush();
      return true;
    },
    select: (ids: string[]) => void selected.push(ids),
  };
  const editor = createRoot((dispose) => {
    onTestFinished(dispose);
    return createQuickEditor({
      board: current,
      session,
      viewport,
      recover: (value) => void recovered.push(value),
    });
  });
  const begin = (request: QuickRequest) => {
    editor.beginQuick(request);
    flush();
  };
  const type = (text: RichText) => {
    editor.setQuickText(text);
    flush();
  };
  const external = (operations: BoardOperation[]) => {
    setCurrent((d) => ({ ...d, elements: apply(d.elements, operations) }));
    flush();
  };
  return { editor, current, view: viewport.view, recovered, selected, begin, type, external };
}

describe('createQuickEditor', () => {
  it('saves typed rich text as one batch and selects the new card', () => {
    const { editor, current, selected, begin, type } = setup(board(shape('a', 0, 0)));
    begin(ask('a', 'bottom'));
    const text: RichText = [{ runs: [{ text: 'Next', italic: true }] }];
    type(text);
    expect(editor.quickEditing()).toMatchObject({ id: 'next', text });
    expect(editor.next()?.operations).toHaveLength(2);

    expect(editor.finishQuick()).toBe(true);
    flush();
    expect(current().elements.next).toMatchObject({ type: 'shape', text });
    expect(current().elements.line).toMatchObject({ start: { id: 'a', side: 'bottom' } });
    expect(selected).toEqual([['next']]);
    expect(editor.quickEditing()).toBeUndefined();
  });

  it('drops a blank continuation on blur but keeps it open for ⌘/Ctrl+Enter', () => {
    const { editor, current, begin } = setup(board(sticky('a', 0, 0)));
    begin(ask('a', 'right'));

    expect(editor.finishQuick(true)).toBe(false);
    flush();
    expect(editor.quickEditing()?.id).toBe('next');

    expect(editor.finishQuick()).toBe(false);
    flush();
    expect(editor.quickEditing()).toBeUndefined();
    expect(Object.keys(current().elements)).toEqual(['a']);
  });

  it('saves an empty card placed by dragging, and Escape discards it', () => {
    const saved = setup(board(sticky('a', 0, 0)));
    saved.begin(ask('a', 'right', { at: { x: 600, y: 0 } }));
    expect(saved.editor.finishQuick()).toBe(true);
    flush();
    expect(saved.current().elements.next).toMatchObject({ text: '' });
    expect(saved.current().elements.line).toMatchObject({ end: { id: 'next' } });

    const cancelled = setup(board(sticky('a', 0, 0)));
    cancelled.begin(ask('a', 'right', { at: { x: 600, y: 0 } }));
    cancelled.editor.cancelQuick();
    flush();
    expect(cancelled.editor.quickEditing()).toBeUndefined();
    expect(Object.keys(cancelled.current().elements)).toEqual(['a']);
  });

  it('switches the shape kind of a pending shape', () => {
    const { editor, begin } = setup(board(shape('a', 0, 0)));
    begin(ask('a', 'right'));
    editor.pickShape('ellipse');
    flush();
    expect(editor.quickEditing()).toMatchObject({ type: 'shape', shape: 'ellipse' });
  });

  it('hands the text to recovery when the save is refused', () => {
    const { editor, recovered, begin, type } = setup(board(sticky('a', 0, 0)), false);
    begin(ask('a', 'right'));
    type([{ runs: [{ text: 'keep me', bold: true }] }]);
    expect(editor.finishQuick()).toBe(false);
    expect(recovered).toEqual(['keep me']);
  });

  it('keeps the draft visible when its origin is deleted elsewhere, then recovers the text', () => {
    const { editor, recovered, begin, type, external } = setup(board(sticky('a', 0, 0)));
    begin(ask('a', 'right'));
    type('orphan');
    external([{ op: 'delete', id: 'a' }]);
    expect(editor.next()).toBeUndefined();
    expect(editor.quickEditing()).toMatchObject({ id: 'next', x: 216 });

    expect(editor.finishQuick()).toBe(false);
    expect(recovered).toEqual(['orphan']);
  });

  it('continues to the right of a saved card and pans it into view', () => {
    const { editor, view, begin, type } = setup(board(sticky('a', 1100, 0)));
    begin(ask('a', 'bottom'));
    type('first');
    expect(editor.finishQuick(true)).toBe(true);
    flush();
    editor.continueFrom('next');
    flush();
    expect(editor.quickEditing()).toMatchObject({ type: 'sticky', x: 1316, y: 200 });
    expect(view().x).toBeLessThan(0);
  });
});

it('builds requests with fresh ids for the card and its connector', () => {
  const origin = sticky('a', 0, 0);
  const first = quickRequest(origin, 'left', { x: 1, y: 2 });
  const second = quickRequest(origin, 'left');
  expect(first).toMatchObject({ originId: 'a', side: 'left', at: { x: 1, y: 2 } });
  expect(first.id).toMatch(/^sticky_/);
  expect(first.lineId).toMatch(/^connector_/);
  expect(new Set([first.id, first.lineId, second.id, second.lineId]).size).toBe(4);
});
