import { describe, expect, it } from 'vitest';
import type { BoardElements } from '../../src/shared';
import { connection, resolveEdgeLabelPositions, snapTarget } from '../../src/web/canvas/geometry';

describe('resolveEdgeLabelPositions', () => {
  it('keeps an unobstructed connector label at the curve midpoint', () => {
    const elements: BoardElements = {
      a: { id: 'a', type: 'shape', shape: 'rounded', x: 0, y: 0, width: 140, height: 60, text: 'A', color: 'white', sectionId: null, zIndex: 1 },
      b: { id: 'b', type: 'shape', shape: 'rounded', x: 360, y: 0, width: 140, height: 60, text: 'B', color: 'white', sectionId: null, zIndex: 2 },
      c1: { id: 'c1', type: 'connector', fromId: 'a', toId: 'b', label: '通常ラベル', startHead: 'none', endHead: 'arrow', color: 'gray', sectionId: null, zIndex: 3 },
    };
    const positions = resolveEdgeLabelPositions(elements);
    const route = connection(elements, elements.c1 as any)!;
    expect(positions.c1).toEqual(route.mid);
  });

  it('separates labels of two crossing connectors so they do not overlap', () => {
    const elements: BoardElements = {
      tl: { id: 'tl', type: 'shape', shape: 'rounded', x: 0, y: 0, width: 160, height: 64, text: 'TL', color: 'blue', sectionId: null, zIndex: 1 },
      br: { id: 'br', type: 'shape', shape: 'rounded', x: 440, y: 260, width: 160, height: 64, text: 'BR', color: 'green', sectionId: null, zIndex: 2 },
      bl: { id: 'bl', type: 'shape', shape: 'rounded', x: 0, y: 260, width: 160, height: 64, text: 'BL', color: 'green', sectionId: null, zIndex: 3 },
      tr: { id: 'tr', type: 'shape', shape: 'rounded', x: 440, y: 0, width: 160, height: 64, text: 'TR', color: 'blue', sectionId: null, zIndex: 4 },
      c1: { id: 'c1', type: 'connector', fromId: 'tl', toId: 'br', label: '確認時間を圧縮', startHead: 'none', endHead: 'arrow', color: 'gray', sectionId: null, zIndex: 5 },
      c2: { id: 'c2', type: 'connector', fromId: 'bl', toId: 'tr', label: '素通り63.4%も保護', startHead: 'none', endHead: 'arrow', color: 'orange', sectionId: null, zIndex: 6 },
    };
    const positions = resolveEdgeLabelPositions(elements);
    const p1 = positions.c1!;
    const p2 = positions.c2!;
    const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    expect(dist).toBeGreaterThan(60);
  });

  it('separates labels on two parallel connectors between the same nodes', () => {
    const elements: BoardElements = {
      a: { id: 'a', type: 'shape', shape: 'rounded', x: 0, y: 0, width: 140, height: 60, text: 'A', color: 'white', sectionId: null, zIndex: 1 },
      b: { id: 'b', type: 'shape', shape: 'rounded', x: 360, y: 0, width: 140, height: 60, text: 'B', color: 'white', sectionId: null, zIndex: 2 },
      c1: { id: 'c1', type: 'connector', fromId: 'a', toId: 'b', label: 'リクエスト', startHead: 'none', endHead: 'arrow', color: 'blue', sectionId: null, zIndex: 3 },
      c2: { id: 'c2', type: 'connector', fromId: 'b', toId: 'a', label: 'レスポンス', startHead: 'none', endHead: 'arrow', color: 'green', sectionId: null, zIndex: 4 },
    };
    const positions = resolveEdgeLabelPositions(elements);
    const p1 = positions.c1!;
    const p2 = positions.c2!;
    expect(Math.hypot(p1.x - p2.x, p1.y - p2.y)).toBeGreaterThan(24);
  });
});

describe('snapTarget', () => {
  const elements: BoardElements = {
    sec: { id: 'sec', type: 'section', title: 'Group', x: 0, y: 0, width: 500, height: 300, color: 'blue', sectionId: null, zIndex: -999 },
    a: { id: 'a', type: 'shape', shape: 'rounded', x: 40, y: 60, width: 140, height: 60, text: 'A', color: 'white', sectionId: 'sec', zIndex: 1 },
    b: { id: 'b', type: 'sticky', x: 260, y: 60, width: 140, height: 100, text: 'B', color: 'yellow', sectionId: 'sec', zIndex: 2 },
  };

  it('snaps magnetically to a nearby card within radius and excludes the source', () => {
    expect(snapTarget(elements, { x: 245, y: 100 }, 'a', 32)?.id).toBe('b');
    expect(snapTarget(elements, { x: 100, y: 90 }, 'a', 32)?.id).toBe('sec');
  });

  it('prefers a card over its enclosing section', () => {
    expect(snapTarget(elements, { x: 300, y: 100 }, 'a', 32)?.id).toBe('b');
  });

  it('returns undefined when outside snap radius of all boxes', () => {
    expect(snapTarget(elements, { x: 900, y: 900 }, 'a', 32)).toBeUndefined();
  });
});
