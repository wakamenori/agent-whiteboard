import { describe, expect, it } from 'vitest';
import {
  connectorRoute,
  elementsWorldBounds,
  elementWorldBounds,
  portPoint,
  routeBounds,
  routePointAndTangent,
  sampleRoute,
  translateConnectorPoints,
  type BoardElements,
  type ConnectorElement,
  type EdgeRoute,
} from '../../src/shared';

function expectOrthogonalPolyline(route: EdgeRoute | undefined) {
  expect(route?.kind).toBe('polyline');
  if (route?.kind !== 'polyline') return;
  expect(route.points.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < route.points.length - 1; i++) {
    const a = route.points[i]!;
    const b = route.points[i + 1]!;
    const orthogonal = Math.abs(a.x - b.x) < 1e-6 || Math.abs(a.y - b.y) < 1e-6;
    expect(orthogonal).toBe(true);
  }
}

describe('shared geometry', () => {
  const elements: BoardElements = {
    a: {
      id: 'a',
      type: 'shape',
      shape: 'rounded',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      color: 'white',
      text: 'A',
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
      color: 'white',
      text: 'B',
      sectionId: null,
      zIndex: 2,
    },
    c: {
      id: 'c',
      type: 'shape',
      shape: 'rounded',
      x: 300,
      y: 160,
      width: 100,
      height: 60,
      color: 'white',
      text: 'C',
      sectionId: null,
      zIndex: 5,
    },
    free: {
      id: 'free',
      type: 'connector',
      start: { kind: 'point', x: 50, y: 200 },
      end: { kind: 'point', x: 450, y: 200 },
      routing: 'straight',
      strokeStyle: 'solid',
      strokeWidth: 'thin',
      startHead: 'none',
      endHead: 'arrow',
      color: 'gray',
      sectionId: null,
      zIndex: 3,
    },
    hybrid: {
      id: 'hybrid',
      type: 'connector',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'point', x: 250, y: 120 },
      routing: 'curved',
      strokeStyle: 'solid',
      strokeWidth: 'thin',
      startHead: 'none',
      endHead: 'arrow',
      color: 'gray',
      sectionId: null,
      zIndex: 4,
    },
  };

  function makeEdge(overrides: Partial<ConnectorElement>): ConnectorElement {
    return {
      ...(elements.free as ConnectorElement),
      id: 'test-edge',
      ...overrides,
    };
  }

  it('computes routes for box-to-box, hybrid, and point-to-point connectors', () => {
    const freeRoute = connectorRoute(elements, elements.free as ConnectorElement);
    expect(freeRoute).toBeDefined();
    expect(freeRoute?.kind).toBe('polyline');
    expect(freeRoute?.start).toEqual({ x: 50, y: 200 });
    expect(freeRoute?.end).toEqual({ x: 450, y: 200 });
    expect(freeRoute?.mid).toEqual({ x: 250, y: 200 });
    expect(freeRoute?.path).toBe('M50,200 L450,200');

    const hybridRoute = connectorRoute(elements, elements.hybrid as ConnectorElement);
    expect(hybridRoute).toBeDefined();
    expect(hybridRoute?.kind).toBe('bezier');
    expect(hybridRoute?.end).toEqual({ x: 250, y: 120 });

    const dangling = makeEdge({ id: 'dangling', start: { kind: 'box', id: 'missing' } });
    expect(connectorRoute(elements, dangling)).toBeUndefined();
  });

  it('routes straight connectors directly between resolved explicit side anchors', () => {
    const edge = makeEdge({
      routing: 'straight',
      start: { kind: 'box', id: 'a', side: 'top' },
      end: { kind: 'box', id: 'c', side: 'left' },
    });
    const route = connectorRoute(elements, edge);
    expect(route?.kind).toBe('polyline');
    expect(route?.start).toEqual({ x: 50, y: 0 });
    expect(route?.end).toEqual({ x: 300, y: 190 });
    expect(route?.path).toBe('M50,0 L300,190');
    expect(route?.mid).toEqual({ x: 175, y: 95 });
  });

  it('arches same-side curved connectors cleanly above both boxes', () => {
    const edge = makeEdge({
      routing: 'curved',
      start: { kind: 'box', id: 'a', side: 'top' },
      end: { kind: 'box', id: 'b', side: 'top' },
    });
    const route = connectorRoute(elements, edge);
    expect(route?.kind).toBe('bezier');
    if (route?.kind !== 'bezier') return;
    expect(route.start).toEqual({ x: 50, y: 0 });
    expect(route.end).toEqual({ x: 350, y: 0 });
    expect(route.c1.y).toBeLessThan(-24);
    expect(route.c2.y).toBeLessThan(-24);
    expect(route.mid.y).toBeLessThan(-24);
    expect(routeBounds(route).y).toBeLessThan(-24);
  });

  it('routes elbow connectors orthogonally for opposite, perpendicular, same-side, and free-point endpoints', () => {
    // Opposite aligned -> single straight horizontal segment
    const aligned = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'a', side: 'right' },
        end: { kind: 'box', id: 'b', side: 'left' },
      }),
    );
    expectOrthogonalPolyline(aligned);
    expect(aligned?.kind === 'polyline' && aligned.points).toEqual([
      { x: 100, y: 30 },
      { x: 300, y: 30 },
    ]);

    // Opposite offset -> Z-bend
    const zBend = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'a', side: 'right' },
        end: { kind: 'box', id: 'c', side: 'left' },
      }),
    );
    expectOrthogonalPolyline(zBend);
    expect(zBend?.kind === 'polyline' && zBend.points.length).toBe(4);

    // Opposite behind -> wrap-around exiting right and entering left
    const behind = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'b', side: 'right' },
        end: { kind: 'box', id: 'a', side: 'left' },
      }),
    );
    expectOrthogonalPolyline(behind);
    expect(behind?.kind === 'polyline' && behind.points[1]!.x).toBeGreaterThanOrEqual(424);

    // Perpendicular forward -> clean L-bend
    const lBend = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'a', side: 'right' },
        end: { kind: 'box', id: 'c', side: 'top' },
      }),
    );
    expectOrthogonalPolyline(lBend);
    expect(lBend?.kind === 'polyline' && lBend.points).toEqual([
      { x: 100, y: 30 },
      { x: 350, y: 30 },
      { x: 350, y: 160 },
    ]);

    // Perpendicular behind -> multi-segment orthogonal route exiting along normal
    const perpBehind = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'b', side: 'right' },
        end: { kind: 'box', id: 'a', side: 'top' },
      }),
    );
    expectOrthogonalPolyline(perpBehind);
    expect(perpBehind?.kind === 'polyline' && perpBehind.points[1]!.x).toBeGreaterThanOrEqual(424);

    // Same-side top->top U-loop above both boxes
    const topLoopEdge = makeEdge({
      routing: 'elbow',
      start: { kind: 'box', id: 'a', side: 'top' },
      end: { kind: 'box', id: 'b', side: 'top' },
    });
    const topLoop = connectorRoute(elements, topLoopEdge);
    expectOrthogonalPolyline(topLoop);
    expect(topLoop?.kind === 'polyline' && topLoop.points).toEqual([
      { x: 50, y: 0 },
      { x: 50, y: -24 },
      { x: 350, y: -24 },
      { x: 350, y: 0 },
    ]);
    // elementWorldBounds covers the U-loop bend at y = -24
    expect(elementWorldBounds(elements, topLoopEdge)?.y).toBe(-24);

    // Same-side bottom->bottom U-loop below both boxes
    const bottomLoop = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'box', id: 'a', side: 'bottom' },
        end: { kind: 'box', id: 'b', side: 'bottom' },
      }),
    );
    expectOrthogonalPolyline(bottomLoop);
    expect(bottomLoop?.kind === 'polyline' && bottomLoop.points[1]!.y).toBe(84);

    // Free-point elbow
    const freeElbow = connectorRoute(
      elements,
      makeEdge({
        routing: 'elbow',
        start: { kind: 'point', x: 10, y: 10 },
        end: { kind: 'point', x: 110, y: 70 },
      }),
    );
    expectOrthogonalPolyline(freeElbow);
    expect(sampleRoute(freeElbow!, 8)).toHaveLength(7);
    expect(routePointAndTangent(freeElbow!, 0.5).point).toEqual(freeElbow!.mid);
  });

  it('places offset ports on the outline of rectangles, ellipses and diamonds', () => {
    const box = { x: 0, y: 0, width: 100, height: 60 };
    expect(portPoint(box, { side: 'top', offset: 0.25 })).toEqual({ x: 25, y: 0 });
    expect(portPoint(box, { side: 'left', offset: 1 })).toEqual({ x: 0, y: 60 });
    const ellipse = portPoint({ ...box, shape: 'ellipse' }, { side: 'top', offset: 0 });
    expect(((ellipse.x - 50) / 50) ** 2 + ((ellipse.y - 30) / 30) ** 2).toBeCloseTo(1);
    expect(portPoint({ ...box, shape: 'diamond' }, { side: 'top', offset: 0 })).toEqual({
      x: 25,
      y: 15,
    });
    for (const shape of ['ellipse', 'diamond'] as const) {
      expect(portPoint({ ...box, shape }, { side: 'right', offset: 0.5 })).toEqual({
        x: 100,
        y: 30,
      });
    }
  });

  it('computes world bounds including free-point connectors and translates only point endpoints', () => {
    expect(elementWorldBounds(elements, elements.free!)).toEqual({
      x: 50,
      y: 200,
      width: 400,
      height: 0,
    });
    expect(elementsWorldBounds(elements, [elements.a!, elements.free!])).toEqual({
      x: 0,
      y: 0,
      width: 450,
      height: 200,
    });
    expect(elementsWorldBounds(elements, [])).toBeUndefined();

    const shifted = translateConnectorPoints(elements.hybrid as ConnectorElement, 20, -10);
    expect(shifted.start).toEqual({ kind: 'box', id: 'a' });
    expect(shifted.end).toEqual({ kind: 'point', x: 270, y: 110 });

    const bent = makeEdge({ start: { kind: 'box', id: 'a' }, end: { kind: 'box', id: 'b' } });
    expect(translateConnectorPoints(bent, 5, 5)).toBe(bent);
    const moved = translateConnectorPoints({ ...bent, waypoint: { x: 1, y: 2 } }, 5, -5);
    expect(moved.waypoint).toEqual({ x: 6, y: -3 });
  });
});
