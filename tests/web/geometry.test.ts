import { describe, expect, it } from 'vitest';
import type { BoardElements, ConnectorElement } from '../../src/shared';
import { linkIntent } from '../../src/web/board/canvas/gestures';
import { resize } from '../../src/web/board/canvas/actions';
import {
  connection,
  resolveEdgeLabelPositions,
  snapTarget,
} from '../../src/web/board/canvas/geometry';

describe('resolveEdgeLabelPositions', () => {
  it('keeps an unobstructed connector label at the curve midpoint', () => {
    const c1: ConnectorElement = {
      id: 'c1',
      type: 'connector',
      fromId: 'a',
      toId: 'b',
      label: '通常ラベル',
      startHead: 'none',
      endHead: 'arrow',
      color: 'gray',
      sectionId: null,
      zIndex: 3,
    };
    const elements: BoardElements = {
      a: {
        id: 'a',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 0,
        width: 140,
        height: 60,
        text: 'A',
        color: 'white',
        sectionId: null,
        zIndex: 1,
      },
      b: {
        id: 'b',
        type: 'shape',
        shape: 'rounded',
        x: 360,
        y: 0,
        width: 140,
        height: 60,
        text: 'B',
        color: 'white',
        sectionId: null,
        zIndex: 2,
      },
      c1,
    };
    const positions = resolveEdgeLabelPositions(elements);
    const route = connection(elements, c1)!;
    expect(positions.c1).toEqual(route.mid);
    expect(positions).toMatchInlineSnapshot(`
      {
        "c1": {
          "x": 250,
          "y": 30,
        },
      }
    `);
  });

  it('separates labels of two crossing connectors so they do not overlap', () => {
    const elements: BoardElements = {
      tl: {
        id: 'tl',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 0,
        width: 160,
        height: 64,
        text: 'TL',
        color: 'blue',
        sectionId: null,
        zIndex: 1,
      },
      br: {
        id: 'br',
        type: 'shape',
        shape: 'rounded',
        x: 440,
        y: 260,
        width: 160,
        height: 64,
        text: 'BR',
        color: 'green',
        sectionId: null,
        zIndex: 2,
      },
      bl: {
        id: 'bl',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 260,
        width: 160,
        height: 64,
        text: 'BL',
        color: 'green',
        sectionId: null,
        zIndex: 3,
      },
      tr: {
        id: 'tr',
        type: 'shape',
        shape: 'rounded',
        x: 440,
        y: 0,
        width: 160,
        height: 64,
        text: 'TR',
        color: 'blue',
        sectionId: null,
        zIndex: 4,
      },
      c1: {
        id: 'c1',
        type: 'connector',
        fromId: 'tl',
        toId: 'br',
        label: '確認時間を圧縮',
        startHead: 'none',
        endHead: 'arrow',
        color: 'gray',
        sectionId: null,
        zIndex: 5,
      },
      c2: {
        id: 'c2',
        type: 'connector',
        fromId: 'bl',
        toId: 'tr',
        label: '素通り63.4%も保護',
        startHead: 'none',
        endHead: 'arrow',
        color: 'orange',
        sectionId: null,
        zIndex: 6,
      },
    };
    const positions = resolveEdgeLabelPositions(elements);
    const p1 = positions.c1!;
    const p2 = positions.c2!;
    const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    expect(dist).toBeGreaterThan(60);
    expect(positions).toMatchInlineSnapshot(`
      {
        "c1": {
          "x": 250.81856,
          "y": 81.73696000000001,
        },
        "c2": {
          "x": 250.81856,
          "y": 242.26304,
        },
      }
    `);
  });

  it('separates labels on two parallel connectors between the same nodes', () => {
    const elements: BoardElements = {
      a: {
        id: 'a',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 0,
        width: 140,
        height: 60,
        text: 'A',
        color: 'white',
        sectionId: null,
        zIndex: 1,
      },
      b: {
        id: 'b',
        type: 'shape',
        shape: 'rounded',
        x: 360,
        y: 0,
        width: 140,
        height: 60,
        text: 'B',
        color: 'white',
        sectionId: null,
        zIndex: 2,
      },
      c1: {
        id: 'c1',
        type: 'connector',
        fromId: 'a',
        toId: 'b',
        label: 'リクエスト',
        startHead: 'none',
        endHead: 'arrow',
        color: 'blue',
        sectionId: null,
        zIndex: 3,
      },
      c2: {
        id: 'c2',
        type: 'connector',
        fromId: 'b',
        toId: 'a',
        label: 'レスポンス',
        startHead: 'none',
        endHead: 'arrow',
        color: 'green',
        sectionId: null,
        zIndex: 4,
      },
    };
    const positions = resolveEdgeLabelPositions(elements);
    const p1 = positions.c1!;
    const p2 = positions.c2!;
    expect(Math.hypot(p1.x - p2.x, p1.y - p2.y)).toBeGreaterThan(24);
    expect(positions).toMatchInlineSnapshot(`
      {
        "c1": {
          "x": 250,
          "y": 56,
        },
        "c2": {
          "x": 250,
          "y": 4,
        },
      }
    `);
  });
});

describe('snapTarget', () => {
  const elements: BoardElements = {
    sec: {
      id: 'sec',
      type: 'section',
      title: 'Group',
      x: 0,
      y: 0,
      width: 500,
      height: 300,
      color: 'blue',
      sectionId: null,
      zIndex: -999,
    },
    a: {
      id: 'a',
      type: 'shape',
      shape: 'rounded',
      x: 40,
      y: 60,
      width: 140,
      height: 60,
      text: 'A',
      color: 'white',
      sectionId: 'sec',
      zIndex: 1,
    },
    b: {
      id: 'b',
      type: 'sticky',
      x: 260,
      y: 60,
      width: 140,
      height: 100,
      text: 'B',
      color: 'yellow',
      sectionId: 'sec',
      zIndex: 2,
    },
  };

  it('snaps magnetically to a nearby card within radius and excludes the source', () => {
    expect(snapTarget(elements, { x: 245, y: 100 }, 'a', 32)?.id).toBe('b');
    expect(snapTarget(elements, { x: 100, y: 90 }, 'a', 32)?.id).toBe('sec');
  });

  it('keeps a click on the same side despite small pointer motion at any zoom', () => {
    const a = elements.a;
    if (!a || a.type !== 'shape') throw Error('missing fixture');
    const start = { x: 30, y: 30 };
    const action = { type: 'link', side: 'e', start, pointer: 1, box: a } as const;
    for (const zoom of [0.25, 1, 2]) {
      const near = { x: 270, y: 80 };
      expect(linkIntent(elements, 'a', near, { x: 36, y: 32 }, zoom, action)).toEqual({
        dragged: false,
        target: undefined,
      });
      expect(linkIntent(elements, 'a', near, { x: 38, y: 30 }, zoom, action).target?.id).toBe('b');
    }
  });

  it('leaves the section interior free for new cards while snapping to its perimeter', () => {
    expect(snapTarget(elements, { x: 180, y: 200 }, 'a', 32, true)).toBeUndefined();
    expect(snapTarget(elements, { x: 2, y: 200 }, 'a', 32, true)?.id).toBe('sec');
    expect(snapTarget(elements, { x: 270, y: 80 }, 'a', 32, true)?.id).toBe('b');
  });

  it('prefers a card over its enclosing section', () => {
    expect(snapTarget(elements, { x: 300, y: 100 }, 'a', 32)?.id).toBe('b');
  });

  it('returns undefined when outside snap radius of all boxes', () => {
    expect(snapTarget(elements, { x: 900, y: 900 }, 'a', 32)).toBeUndefined();
  });
});

describe('resize', () => {
  const box = {
    id: 'b',
    type: 'shape' as const,
    shape: 'rounded' as const,
    x: 100,
    y: 100,
    width: 200,
    height: 100,
    text: 'B',
    color: 'white' as const,
    sectionId: null,
    zIndex: 1,
  };

  it('resizes single edges along one axis only', () => {
    expect(resize(box, 'e', { x: 40, y: 99 })).toMatchObject({
      x: 100,
      y: 100,
      width: 240,
      height: 100,
    });
    expect(resize(box, 'w', { x: 40, y: 99 })).toMatchObject({
      x: 140,
      y: 100,
      width: 160,
      height: 100,
    });
    expect(resize(box, 's', { x: 99, y: 30 })).toMatchObject({
      x: 100,
      y: 100,
      width: 200,
      height: 130,
    });
    expect(resize(box, 'n', { x: 99, y: 30 })).toMatchObject({
      x: 100,
      y: 130,
      width: 200,
      height: 70,
    });
  });

  it('resizes corners along both axes', () => {
    expect(resize(box, 'se', { x: 20, y: 10 })).toMatchObject({
      x: 100,
      y: 100,
      width: 220,
      height: 110,
    });
    expect(resize(box, 'nw', { x: 20, y: 10 })).toMatchObject({
      x: 120,
      y: 110,
      width: 180,
      height: 90,
    });
  });
});
