import { describe, expect, it } from 'vitest';
import type { BoardElements, ConnectorElement, ShapeElement } from '../../src/shared';
import { resize } from '../../src/web/board/canvas/actions';
import {
  connection,
  resolveEdgeLabelPositions,
  snapTarget,
} from '../../src/web/board/canvas/geometry';
import { resolvePointerDownPlan } from '../../src/web/board/canvas/gestures';
import {
  DARK_CONTRAST_TEXT,
  palette,
  resolveBoxVisuals,
  resolveConnectorStroke,
} from '../../src/web/drawing/palette';

describe('resolveEdgeLabelPositions', () => {
  it('keeps an unobstructed connector label at the curve midpoint', () => {
    const c1: ConnectorElement = {
      id: 'c1',
      type: 'connector',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'b' },
      routing: 'curved',
      strokeStyle: 'solid',
      strokeWidth: 'thin',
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
        start: { kind: 'box', id: 'tl' },
        end: { kind: 'box', id: 'br' },
        routing: 'curved',
        strokeStyle: 'solid',
        strokeWidth: 'thin',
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
        start: { kind: 'box', id: 'bl' },
        end: { kind: 'box', id: 'tr' },
        routing: 'curved',
        strokeStyle: 'solid',
        strokeWidth: 'thin',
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
        start: { kind: 'box', id: 'a' },
        end: { kind: 'box', id: 'b' },
        routing: 'curved',
        strokeStyle: 'solid',
        strokeWidth: 'thin',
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
        start: { kind: 'box', id: 'b' },
        end: { kind: 'box', id: 'a' },
        routing: 'curved',
        strokeStyle: 'solid',
        strokeWidth: 'thin',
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

  it('moves a connector label clear of a section header pill', () => {
    const c1: ConnectorElement = {
      id: 'c1',
      type: 'connector',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'b' },
      routing: 'curved',
      strokeStyle: 'solid',
      strokeWidth: 'thin',
      label: '遷移',
      startHead: 'none',
      endHead: 'arrow',
      color: 'gray',
      sectionId: null,
      zIndex: 3,
    };
    const elements: BoardElements = {
      sec: {
        id: 'sec',
        type: 'section',
        title: '承認フロー',
        x: 160,
        y: 0,
        width: 320,
        height: 240,
        color: 'blue',
        sectionId: null,
        zIndex: -999,
      },
      a: {
        id: 'a',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 0,
        width: 120,
        height: 56,
        text: 'A',
        color: 'white',
        sectionId: null,
        zIndex: 1,
      },
      b: {
        id: 'b',
        type: 'shape',
        shape: 'rounded',
        x: 400,
        y: 0,
        width: 120,
        height: 56,
        text: 'B',
        color: 'white',
        sectionId: null,
        zIndex: 2,
      },
      c1,
    };
    const route = connection(elements, c1)!;
    const pos = resolveEdgeLabelPositions(elements).c1!;
    expect(pos).not.toEqual(route.mid);
    // Section header pill occupies y: 11..45 starting at x: 172; label should move out of it.
    const overlapsPillBand = pos.x >= 172 && pos.x <= 290 && pos.y >= 11 && pos.y <= 45;
    expect(overlapsPillBand).toBe(false);
  });

  it('places labels cleanly along elbow and straight polyline routes', () => {
    const elbowEdge: ConnectorElement = {
      id: 'elbow',
      type: 'connector',
      start: { kind: 'box', id: 'a', side: 'top' },
      end: { kind: 'box', id: 'b', side: 'top' },
      routing: 'elbow',
      strokeStyle: 'dashed',
      strokeWidth: 'thin',
      label: 'リトライ',
      startHead: 'none',
      endHead: 'arrow',
      color: 'orange',
      sectionId: null,
      zIndex: 3,
    };
    const straightEdge: ConnectorElement = {
      id: 'straight',
      type: 'connector',
      start: { kind: 'point', x: 0, y: 200 },
      end: { kind: 'point', x: 400, y: 200 },
      routing: 'straight',
      strokeStyle: 'solid',
      strokeWidth: 'thick',
      label: '時間軸',
      startHead: 'none',
      endHead: 'arrow',
      color: 'gray',
      sectionId: null,
      zIndex: 4,
    };
    const elements: BoardElements = {
      a: {
        id: 'a',
        type: 'shape',
        shape: 'rounded',
        x: 0,
        y: 0,
        width: 100,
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
        x: 300,
        y: 0,
        width: 100,
        height: 60,
        text: 'B',
        color: 'white',
        sectionId: null,
        zIndex: 2,
      },
      elbow: elbowEdge,
      straight: straightEdge,
    };
    const positions = resolveEdgeLabelPositions(elements);
    expect(positions.elbow).toEqual(connection(elements, elbowEdge)!.mid);
    expect(positions.elbow!.y).toBe(-24);
    expect(positions.straight).toEqual({ x: 200, y: 200 });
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
    expect(snapTarget(elements, { x: 100, y: 90 }, 'a', 32)).toBeUndefined();
  });

  it('does not snap inside a section interior, but snaps near its border perimeter', () => {
    expect(snapTarget(elements, { x: 250, y: 220 }, undefined, 32)).toBeUndefined();
    expect(snapTarget(elements, { x: 12, y: 200 }, undefined, 32)?.id).toBe('sec');
    expect(snapTarget(elements, { x: -12, y: 200 }, undefined, 32)?.id).toBe('sec');
    expect(snapTarget(elements, { x: 250, y: 290 }, undefined, 32)?.id).toBe('sec');
  });

  it('prefers a card over its enclosing section', () => {
    expect(snapTarget(elements, { x: 300, y: 100 }, 'a', 32)?.id).toBe('b');
  });

  it('returns undefined when outside snap radius of all boxes', () => {
    expect(snapTarget(elements, { x: 900, y: 900 }, 'a', 32)).toBeUndefined();
  });
});

describe('connector gestures and visual derivation', () => {
  it('records explicit anchor side when dragging from a link handle and starts free points inside section interiors', () => {
    const card: ShapeElement = {
      id: 'card',
      type: 'shape',
      shape: 'rounded',
      x: 100,
      y: 100,
      width: 160,
      height: 80,
      text: 'Card',
      color: 'blue-bold',
      sectionId: 'sec',
      zIndex: 1,
    };
    const elements: BoardElements = {
      sec: {
        id: 'sec',
        type: 'section',
        title: 'Zone',
        x: 0,
        y: 0,
        width: 600,
        height: 400,
        color: 'blue',
        sectionId: null,
        zIndex: -999,
      },
      card,
    };

    const handlePlan = resolvePointerDownPlan({
      pointerId: 1,
      button: 0,
      shiftKey: false,
      start: { x: 180, y: 80 },
      at: { x: 180, y: 80 },
      view: { x: 0, y: 0, zoom: 1 },
      tool: 'select',
      space: false,
      source: undefined,
      hitElementId: undefined,
      handle: 'link',
      handleSide: 'top',
      singleBox: card,
      snappedTarget: undefined,
      elements,
      selection: ['card'],
    });
    expect(handlePlan).toMatchObject({
      kind: 'startLink',
      source: { kind: 'box', id: 'card', side: 'top' },
    });

    const interiorPlan = resolvePointerDownPlan({
      pointerId: 2,
      button: 0,
      shiftKey: false,
      start: { x: 400, y: 250 },
      at: { x: 400, y: 250 },
      view: { x: 0, y: 0, zoom: 1 },
      tool: 'connector',
      space: false,
      source: undefined,
      hitElementId: 'sec',
      handle: undefined,
      handleSide: undefined,
      singleBox: undefined,
      snappedTarget: undefined,
      elements,
      selection: [],
    });
    expect(interiorPlan).toMatchObject({
      kind: 'startLink',
      source: { kind: 'point', x: 400, y: 250 },
      selectBox: false,
    });
  });

  it('derives dark contrast text for bold shapes with soft or none fills and resolves border/stroke tokens', () => {
    const base: ShapeElement = {
      id: 's',
      type: 'shape',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      text: 'Zone',
      color: 'blue-bold',
      sectionId: null,
      zIndex: 1,
    };
    expect(resolveBoxVisuals(base)).toMatchObject({
      text: '#ffffff',
      border: palette['blue-bold'].ink,
      fillStyle: 'solid',
      borderStyle: 'solid',
      textAlign: 'center',
    });
    expect(
      resolveBoxVisuals({
        ...base,
        fillStyle: 'soft',
        borderStyle: 'dashed',
        borderColor: 'red-bold',
        textAlign: 'left',
      }),
    ).toMatchObject({
      text: DARK_CONTRAST_TEXT,
      border: palette['red-bold'].ink,
      fillStyle: 'soft',
      borderStyle: 'dashed',
      textAlign: 'left',
    });
    expect(resolveBoxVisuals({ ...base, color: 'black', fillStyle: 'none' }).text).toBe(
      DARK_CONTRAST_TEXT,
    );
    expect(resolveConnectorStroke({ strokeStyle: 'dashed', strokeWidth: 'thin' }, false)).toEqual({
      width: 2,
      dashArray: '8 6',
    });
    expect(resolveConnectorStroke({ strokeStyle: 'dashed', strokeWidth: 'thick' }, true)).toEqual({
      width: 5,
      dashArray: '11 8',
    });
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
