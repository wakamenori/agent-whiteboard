import { describe, it, expect } from 'vitest';
import { applyOperations } from '../../src/shared';
import { boardWith, sticky, section, connector, boxes } from '../shared/helpers';
import {
  wrapSelection,
  touchesLockedFrame,
  revealDelta,
} from '../../src/web/board/canvas/organize';
const items = boardWith(
  ...['a', 'b', 'c'].map((id, i) => sticky(id, { x: i * 180, y: 110, width: 120, height: 100 })),
  connector('ab', 'a', 'b', { label: 'Keep' }),
);
describe('organize selected objects', () => {
  it('predicts unselected members and wraps in one batch', () => {
    const wrap = wrapSelection(items.elements, boxes(items, ['a', 'c']), 'group');
    expect(wrap?.extras).toEqual(['b']);
    const out = applyOperations(items, wrap?.operations ?? []).board;
    expect(boxes(out, ['a', 'b', 'c']).map((x) => x.sectionId)).toEqual([
      'group',
      'group',
      'group',
    ]);
    expect(out.elements.ab).toEqual(items.elements.ab);
  });
  it('keeps a locked frame fixed even when an ancestor moves, allowing edits to children', () => {
    const d = boardWith(
      section('p'),
      section('s', { sectionId: 'p' }),
      sticky('n', { sectionId: 's' }),
    );
    const locked = new Set(['s']);
    expect(touchesLockedFrame(d, [{ op: 'update', id: 's', patch: { x: 3 } }], locked)).toBe(true);
    expect(touchesLockedFrame(d, [{ op: 'delete', id: 'p' }], locked)).toBe(true);
    expect(touchesLockedFrame(d, [{ op: 'update', id: 'n', patch: { x: 13 } }], locked)).toBe(
      false,
    );
    expect(wrapSelection(d.elements, boxes(d, ['p', 'n']), 'other')).toBeUndefined();
  });
  it('only pans a hidden edge into view and leaves oversized visible ranges alone', () => {
    expect(revealDelta(15, 75, 10, 100)).toBe(0);
    expect(revealDelta(30, 110, 10, 100)).toBe(-10);
    expect(revealDelta(-30, 180, 10, 100)).toBe(0);
  });
});
