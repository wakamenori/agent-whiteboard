import { describe, expect, it } from 'vitest';
import {
  prepareCanvasHistoryShortcut,
  resolveShortcut,
  type ShortcutKeyEvent,
} from '../../src/web/board/canvas/shortcuts';

const press = (key: string, modifiers: Partial<ShortcutKeyEvent> = {}) =>
  resolveShortcut({
    key,
    code: '',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...modifiers,
  });

describe('resolveShortcut', () => {
  it.each([
    ['v', 'select'],
    ['h', 'hand'],
    ['s', 'sticky'],
    ['t', 'text'],
    ['x', 'connector'],
    ['l', 'connector'],
    ['f', 'section'],
  ])('%s chooses %s', (key, tool) => {
    expect(press(key)).toEqual({ type: 'tool', tool });
  });

  it('chooses the shape along with the tool', () => {
    expect(press('r')).toEqual({ type: 'tool', tool: 'shape', kind: 'rectangle' });
    expect(press('o')).toEqual({ type: 'tool', tool: 'shape', kind: 'ellipse' });
  });

  it('tells a section from a sticky by Shift, not by Caps Lock', () => {
    expect(press('S', { shiftKey: true })).toEqual({ type: 'tool', tool: 'section' });
    expect(press('S')).toEqual({ type: 'tool', tool: 'sticky' });
  });

  it('zooms with Shift and a digit on any layout', () => {
    expect(press('!', { code: 'Digit1', shiftKey: true })).toEqual({ type: 'zoom', to: 'fit' });
    expect(press('"', { code: 'Digit2', shiftKey: true })).toEqual({
      type: 'zoom',
      to: 'selection',
    });
    expect(press('@', { code: 'Digit2', shiftKey: true })).toEqual({
      type: 'zoom',
      to: 'selection',
    });
    // On a Japanese keyboard Shift+0 may report the plain digit.
    expect(press('0', { code: 'Digit0', shiftKey: true })).toEqual({ type: 'zoom', to: 'reset' });
    // Shift+- types "=" on a Japanese keyboard and must not zoom in.
    expect(press('=', { code: 'Minus', shiftKey: true })).toBeUndefined();
    expect(press('=', { code: 'Minus', shiftKey: true, ctrlKey: true })).toBeUndefined();
    expect(press('=', { code: 'Equal', metaKey: true })).toEqual({ type: 'zoom', to: 'in' });
  });

  it('zooms in and out with and without the command key', () => {
    for (const modifiers of [{}, { metaKey: true }, { ctrlKey: true }]) {
      expect(press('+', { ...modifiers, shiftKey: true })).toEqual({ type: 'zoom', to: 'in' });
      expect(press('-', modifiers)).toEqual({ type: 'zoom', to: 'out' });
    }
    expect(press('0', { metaKey: true })).toEqual({ type: 'zoom', to: 'reset' });
  });

  it('nudges further with Shift', () => {
    expect(press('ArrowLeft')).toEqual({ type: 'nudge', x: -1, y: 0 });
    expect(press('ArrowDown', { shiftKey: true })).toEqual({ type: 'nudge', x: 0, y: 10 });
  });

  it('maps editing commands and leaves browser commands alone', () => {
    expect(press('z', { metaKey: true })).toEqual({ type: 'undo' });
    expect(press('Z', { metaKey: true, shiftKey: true })).toEqual({ type: 'redo' });
    expect(press('d', { metaKey: true })).toEqual({ type: 'duplicate' });
    expect(press('a', { ctrlKey: true })).toEqual({ type: 'selectAll' });
    for (const key of ['c', 'r', 'l', 't', 'ArrowLeft'])
      expect(press(key, { metaKey: true })).toBeUndefined();
    expect(press('R', { metaKey: true, shiftKey: true })).toBeUndefined();
    expect(press('s', { altKey: true })).toBeUndefined();
    expect(press('c')).toBeUndefined();
  });

  it('flushes active nudges and prevents Board undo while a canvas pointer gesture is active', () => {
    let nudgesFlushed = 0;
    let prevented = false;
    const makeEvent = () => ({
      defaultPrevented: false,
      isComposing: false,
      altKey: false,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      key: 'z',
      target: null,
      preventDefault() {
        prevented = true;
      },
    });

    prepareCanvasHistoryShortcut(makeEvent(), false, () => {
      nudgesFlushed++;
    });
    expect(nudgesFlushed).toBe(1);
    expect(prevented).toBe(false);

    prepareCanvasHistoryShortcut(makeEvent(), true, () => {
      nudgesFlushed++;
    });
    expect(nudgesFlushed).toBe(2);
    expect(prevented).toBe(true);
  });
});
