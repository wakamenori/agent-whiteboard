import { describe, expect, it } from 'vitest';
import {
  connectorRoute,
  elementsWorldBounds,
  elementWorldBounds,
  translateConnectorPoints,
  type BoardElements,
  type ConnectorElement,
} from '../../src/shared';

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

  it('computes routes for box-to-box, hybrid, and point-to-point connectors', () => {
    const freeRoute = connectorRoute(elements, elements.free as ConnectorElement);
    expect(freeRoute).toBeDefined();
    expect(freeRoute?.start).toEqual({ x: 50, y: 200 });
    expect(freeRoute?.end).toEqual({ x: 450, y: 200 });
    expect(freeRoute?.mid).toEqual({ x: 250, y: 200 });

    const hybridRoute = connectorRoute(elements, elements.hybrid as ConnectorElement);
    expect(hybridRoute).toBeDefined();
    expect(hybridRoute?.end).toEqual({ x: 250, y: 120 });

    const dangling: ConnectorElement = {
      ...(elements.free as ConnectorElement),
      id: 'dangling',
      start: { kind: 'box', id: 'missing' },
    };
    expect(connectorRoute(elements, dangling)).toBeUndefined();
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
  });
});
