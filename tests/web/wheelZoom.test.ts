import { describe, expect, it } from 'vitest';
import { resolveWheelPlan, type WheelInput } from '../../src/web/board/canvas/gestures';

const wheel = (overrides: Partial<WheelInput> = {}) =>
  resolveWheelPlan({
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    pageHeight: 800,
    ...overrides,
  });

const zoomFactor = (overrides: Partial<WheelInput>) => {
  const plan = wheel({ ctrlKey: true, ...overrides });
  expect(plan.kind).toBe('zoom');
  if (plan.kind !== 'zoom') throw new Error('expected zoom plan');
  return plan.factor;
};

describe('resolveWheelPlan', () => {
  it('preserves exact exponential scaling for low-speed zoom', () => {
    expect(zoomFactor({ deltaY: -10 })).toBeCloseTo(Math.exp(10 * 0.008), 12);
    expect(zoomFactor({ deltaY: -24 })).toBeCloseTo(Math.exp(24 * 0.008), 12);
    expect(zoomFactor({ deltaY: 10 })).toBeCloseTo(Math.exp(-10 * 0.008), 12);
    expect(zoomFactor({ deltaY: 24 })).toBeCloseTo(Math.exp(-24 * 0.008), 12);
  });

  it('compresses excess delta above the knee during high-speed zoom', () => {
    const fast50 = zoomFactor({ deltaY: -50 });
    expect(fast50).toBeCloseTo(Math.exp((24 + (50 - 24) * 0.25) * 0.008), 12);
    expect(fast50).toBeLessThan(Math.exp(50 * 0.008));

    const fast100 = zoomFactor({ deltaY: -100 });
    expect(fast100).toBeCloseTo(Math.exp((24 + (100 - 24) * 0.25) * 0.008), 12);
    expect(fast100).toBeLessThan(Math.exp(100 * 0.008));
  });

  it('caps extreme single-event zoom including page mode', () => {
    const maxZoomIn = Math.exp(60 * 0.008);
    expect(zoomFactor({ deltaY: -200 })).toBeCloseTo(maxZoomIn, 12);
    expect(zoomFactor({ deltaY: -500 })).toBeCloseTo(maxZoomIn, 12);
    expect(zoomFactor({ deltaY: -1, deltaMode: 2, pageHeight: 800 })).toBeCloseTo(maxZoomIn, 12);
    expect(zoomFactor({ deltaY: 500 })).toBeCloseTo(Math.exp(-60 * 0.008), 12);
  });

  it('keeps zoom-in and zoom-out symmetric and returns factor 1 for zero deltas', () => {
    for (const delta of [10, 24, 50, 100, 200, 500]) {
      expect(zoomFactor({ deltaY: -delta }) * zoomFactor({ deltaY: delta })).toBeCloseTo(1, 12);
    }
    expect(zoomFactor({ deltaY: 0 })).toBe(1);
    expect(zoomFactor({ deltaY: -0 })).toBe(1);
  });

  it('scales line-mode deltas by 16 before compression for zoom and pan', () => {
    expect(zoomFactor({ deltaY: -1, deltaMode: 1 })).toBeCloseTo(Math.exp(16 * 0.008), 12);
    expect(zoomFactor({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(
      Math.exp((24 + (48 - 24) * 0.25) * 0.008),
      12,
    );
    expect(wheel({ deltaX: 2, deltaY: -3, deltaMode: 1 })).toEqual({
      kind: 'pan',
      dx: 32,
      dy: -48,
    });
  });

  it('triggers zoom on ctrlKey or metaKey and pans when neither is pressed', () => {
    expect(wheel({ deltaX: 12, deltaY: -10, ctrlKey: true })).toEqual({
      kind: 'zoom',
      factor: Math.exp(10 * 0.008),
    });
    expect(wheel({ deltaX: 12, deltaY: -10, metaKey: true })).toEqual({
      kind: 'zoom',
      factor: Math.exp(10 * 0.008),
    });
    expect(wheel({ deltaX: 12, deltaY: -10 })).toEqual({
      kind: 'pan',
      dx: 12,
      dy: -10,
    });
  });
});
