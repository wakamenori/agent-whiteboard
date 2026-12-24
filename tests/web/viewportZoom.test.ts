import { createRoot, flush } from 'solid-js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createViewport } from '../../src/web/board/canvas/viewport';

function setupViewport() {
  vi.useFakeTimers();
  vi.stubGlobal('innerWidth', 1000);
  vi.stubGlobal('innerHeight', 500);
  const result = createRoot((dispose) => ({ viewport: createViewport(), dispose }));
  onTestFinished(() => {
    result.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  return result;
}

describe('viewport pinch zoom', () => {
  it('holds starting layoutZoom on frame 1 and re-anchors only when magnifying past 2x below 100%', () => {
    const { viewport } = setupViewport();
    viewport.zoomBy(0.5);
    flush();
    const at = { x: 250, y: 125 };
    const anchor = viewport.world(at);
    expect(anchor).toEqual({ x: -500, y: -250 });

    // Up to 2x magnification keeps starting layoutZoom (0.5) so frame 1 triggers zero relayout.
    viewport.pinchZoomBy(2, at);
    flush();
    expect(viewport.pinching()).toBe(true);
    expect(viewport.layoutZoom()).toBe(0.5);
    expect(viewport.outlineZoom()).toBe(0.5);
    expect(viewport.view()).toEqual({ x: 750, y: 375, zoom: 1 });
    expect(viewport.screen(anchor)).toEqual(at);
    expect(viewport.world(at)).toEqual(anchor);

    // Magnifying past 2x from < 100% lazily upgrades layoutZoom (capped at 1) to prevent bar artifacts.
    vi.advanceTimersByTime(100);
    viewport.pinchZoomBy(2, at);
    flush();
    expect(viewport.layoutZoom()).toBe(1);
    expect(viewport.outlineZoom()).toBe(0.5);
    expect(viewport.view()).toEqual({ x: 1250, y: 625, zoom: 2 });
    expect(viewport.screen(anchor)).toEqual(at);

    vi.advanceTimersByTime(100);
    flush();
    expect(viewport.pinching()).toBe(true);
    expect(viewport.layoutZoom()).toBe(1);
    expect(viewport.outlineZoom()).toBe(0.5);

    vi.advanceTimersByTime(50);
    flush();
    expect(viewport.pinching()).toBe(false);
    expect(viewport.layoutZoom()).toBe(2);
    expect(viewport.view()).toEqual({ x: 1250, y: 625, zoom: 2 });
    expect(viewport.screen(anchor)).toEqual(at);

    // Zooming out from >= 100% keeps starting layoutZoom until settle.
    viewport.pinchZoomBy(0.5, at);
    flush();
    expect(viewport.layoutZoom()).toBe(2);
    expect(viewport.view().zoom).toBe(1);
    expect(viewport.screen(anchor)).toEqual(at);
  });

  it('never bumps layoutZoom to 100% when zooming out from a zoomed-out view', () => {
    const { viewport } = setupViewport();
    viewport.zoomBy(0.1);
    flush();
    const at = { x: 400, y: 200 };
    const anchor = viewport.world(at);

    viewport.pinchZoomBy(0.5, at);
    flush();
    expect(viewport.pinching()).toBe(true);
    expect(viewport.layoutZoom()).toBeCloseTo(0.1);
    expect(viewport.outlineZoom()).toBeCloseTo(0.1);
    expect(viewport.view().zoom).toBeCloseTo(0.05);
    expect(viewport.screen(anchor).x).toBeCloseTo(at.x);
    expect(viewport.screen(anchor).y).toBeCloseTo(at.y);

    vi.advanceTimersByTime(150);
    flush();
    expect(viewport.pinching()).toBe(false);
    expect(viewport.layoutZoom()).toBeCloseTo(0.05);
  });

  it('steps layoutZoom progressively on large continuous zoom-in from fit view', () => {
    const { viewport } = setupViewport();
    viewport.zoomBy(0.05);
    flush();

    // Small initial pinch keeps layoutZoom at 0.05 (no frame-1 relayout).
    viewport.pinchZoomBy(1.5);
    flush();
    expect(viewport.layoutZoom()).toBeCloseTo(0.05);

    // Crossing 2x upgrades layoutZoom to min(1, zoom * 2) instead of jumping straight to 1.
    viewport.pinchZoomBy(1.5);
    flush();
    expect(viewport.view().zoom).toBeCloseTo(0.1125);
    expect(viewport.layoutZoom()).toBeCloseTo(0.225);
    expect(viewport.outlineZoom()).toBeCloseTo(0.05);
  });

  it('keeps the world anchor under a moving touch midpoint', () => {
    const { viewport } = setupViewport();
    const before = { x: 300, y: 150 };
    const after = { x: 340, y: 180 };
    const anchor = viewport.world(before);
    viewport.pinchZoomBy(2, before);
    flush();
    viewport.setView((v) => ({
      ...v,
      x: v.x + after.x - before.x,
      y: v.y + after.y - before.y,
    }));
    flush();
    expect(viewport.layoutZoom()).toBe(1);
    expect(viewport.view()).toEqual({ x: 740, y: 380, zoom: 2 });
    expect(viewport.screen(anchor)).toEqual(after);
    expect(viewport.world(after)).toEqual(anchor);
  });

  it('keeps immediate zoom and fit operations responsive while a base is held', () => {
    const { viewport } = setupViewport();
    viewport.pinchZoomBy(2);
    flush();
    viewport.zoomBy(0.5);
    flush();
    expect(viewport.layoutZoom()).toBe(1);
    expect(viewport.view().zoom).toBe(1);

    viewport.fitRect({ x: 100, y: 50, width: 500, height: 250 });
    flush();
    expect(viewport.layoutZoom()).toBe(1);
    expect(viewport.view()).toEqual({ x: -200, y: -100, zoom: 2 });
    expect(viewport.screen({ x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
    vi.advanceTimersByTime(150);
    flush();
    expect(viewport.layoutZoom()).toBe(2);
    expect(viewport.screen({ x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
  });

  it('changes layout zoom immediately for non-pinch zoom and fit', () => {
    const { viewport } = setupViewport();
    viewport.zoomBy(0.5);
    flush();
    expect(viewport.pinching()).toBe(false);
    expect(viewport.layoutZoom()).toBe(0.5);
    viewport.fitRect({ x: 100, y: 50, width: 500, height: 250 });
    flush();
    expect(viewport.pinching()).toBe(false);
    expect(viewport.layoutZoom()).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels pending settlement when the viewport is disposed', () => {
    const { viewport, dispose } = setupViewport();
    viewport.pinchZoomBy(2);
    flush();
    expect(vi.getTimerCount()).toBe(1);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
