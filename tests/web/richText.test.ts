import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ShapeElement } from '../../src/shared';
import { groupRichTextBlocks } from '../../src/web/drawing/RichText';
import { measureCanvasMetrics, requiredWorldHeight } from '../../src/web/ui/richTextLayout';

describe('groupRichTextBlocks', () => {
  it('splits plain strings on newlines and preserves empty paragraphs', () => {
    expect(groupRichTextBlocks('alpha\n\nbeta')).toEqual([
      { kind: 'paragraph', block: { runs: ['alpha'] } },
      { kind: 'paragraph', block: { runs: [] } },
      { kind: 'paragraph', block: { runs: ['beta'] } },
    ]);
    expect(groupRichTextBlocks('')).toEqual([{ kind: 'paragraph', block: { runs: [] } }]);
    expect(groupRichTextBlocks([])).toEqual([{ kind: 'paragraph', block: { runs: [] } }]);
  });

  it('groups consecutive same-kind list blocks while separating paragraphs and distinct list kinds', () => {
    expect(
      groupRichTextBlocks([
        { runs: [{ text: 'Title', bold: true }] },
        { list: 'bullet', runs: ['a'] },
        { list: 'bullet', runs: ['b', { br: true }, 'c'] },
        { list: 'ordered', runs: ['1'] },
        { list: 'ordered', runs: ['2'] },
        { runs: [] },
        { list: 'bullet', runs: ['tail'] },
      ]),
    ).toEqual([
      { kind: 'paragraph', block: { runs: [{ text: 'Title', bold: true }] } },
      {
        kind: 'bullet',
        blocks: [
          { list: 'bullet', runs: ['a'] },
          { list: 'bullet', runs: ['b', { br: true }, 'c'] },
        ],
      },
      {
        kind: 'ordered',
        blocks: [
          { list: 'ordered', runs: ['1'] },
          { list: 'ordered', runs: ['2'] },
        ],
      },
      { kind: 'paragraph', block: { runs: [] } },
      { kind: 'bullet', blocks: [{ list: 'bullet', runs: ['tail'] }] },
    ]);
  });
});

describe('richTextLayout world-space overlay metrics', () => {
  it('lays out the canvas overlay in 1x world dimensions scaled by zoom and reads world height directly', () => {
    const zoom = 0.5;
    const contentEl = {
      getBoundingClientRect: () => ({ left: 101, top: 201, width: 98, height: 48, bottom: 249 }),
    };
    const boxEl = {
      classList: { contains: () => false },
      querySelector: (selector: string) => (selector === '.content' ? contentEl : null),
      getBoundingClientRect: () => ({ left: 100, top: 200, width: 100, height: 50, bottom: 250 }),
    };
    const styles = new Map<unknown, Record<string, string>>([
      [
        contentEl,
        {
          fontSize: '16px',
          paddingTop: '16px',
          paddingRight: '16px',
          paddingBottom: '16px',
          paddingLeft: '16px',
          color: 'rgb(39, 39, 55)',
          textAlign: 'left',
        },
      ],
      [boxEl, { borderTopWidth: '2px', borderBottomWidth: '2px' }],
    ]);
    vi.stubGlobal('getComputedStyle', (el: unknown) => styles.get(el));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const shape: ShapeElement = {
      id: 'shape-1',
      type: 'shape',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      color: 'blue',
      text: 'Hello',
      zIndex: 1,
    };

    const metrics = measureCanvasMetrics(boxEl as unknown as HTMLElement, shape, zoom);
    if (!metrics) throw new Error('expected canvas metrics');
    expect(metrics.overlay).toEqual({
      left: '101px',
      top: '201px',
      width: '196px',
      'min-height': '96px',
      transform: 'scale(0.5)',
      'justify-content': 'safe center',
    });
    expect(metrics.mount).toEqual({
      'font-size': '16px',
      'line-height': 1.5,
      padding: '16px 16px 16px 16px',
      color: 'rgb(39, 39, 55)',
      'text-align': 'left',
    });
    expect(metrics.borderWorldV).toBe(4);

    expect(
      requiredWorldHeight({ offsetHeight: 96 } as HTMLElement, shape, metrics),
    ).toBeUndefined();
    expect(requiredWorldHeight({ offsetHeight: 120 } as HTMLElement, shape, metrics)).toBe(124);
  });
});
