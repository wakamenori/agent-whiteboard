import { createRoot, flush } from 'solid-js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBoardDocument } from '../../src/shared';
import { createViewport, parseCaptureRect } from '../../src/web/board/canvas/viewport';
import { createSession } from '../../src/web/board/session';

describe('capture mode viewport helpers', () => {
  it('parses a valid capture query string', () => {
    expect(parseCaptureRect('?capture=1&x=-40.5&y=12&w=800&h=600')).toEqual({
      x: -40.5,
      y: 12,
      width: 800,
      height: 600,
    });
  });

  it('returns undefined when capture flag is absent or coordinates are invalid', () => {
    expect(parseCaptureRect('')).toBeUndefined();
    expect(parseCaptureRect('?x=0&y=0&w=100&h=100')).toBeUndefined();
    expect(parseCaptureRect('?capture=0&x=0&y=0&w=100&h=100')).toBeUndefined();
    expect(parseCaptureRect('?capture=1&x=0&y=0&w=0&h=100')).toBeUndefined();
    expect(parseCaptureRect('?capture=1&x=0&y=0&w=100&h=-5')).toBeUndefined();
    expect(parseCaptureRect('?capture=1&x=abc&y=0&w=100&h=100')).toBeUndefined();
    expect(parseCaptureRect('?capture=1&x=&y=0&w=100&h=100')).toBeUndefined();
  });

  it('fits a world rectangle edge-to-edge in the viewport without chrome margins', () => {
    const prevInnerWidth = globalThis.innerWidth;
    const prevInnerHeight = globalThis.innerHeight;
    Object.defineProperty(globalThis, 'innerWidth', { value: 1000, configurable: true });
    Object.defineProperty(globalThis, 'innerHeight', { value: 500, configurable: true });
    try {
      const { viewport, dispose } = createRoot((disposeRoot) => ({
        viewport: createViewport(),
        dispose: disposeRoot,
      }));
      try {
        viewport.fitRect({ x: 100, y: 50, width: 500, height: 250 });
        flush();
        expect(viewport.view()).toEqual({ x: -200, y: -100, zoom: 2 });
        expect(viewport.screen({ x: 100, y: 50 })).toEqual({ x: 0, y: 0 });
        expect(viewport.screen({ x: 600, y: 300 })).toEqual({ x: 1000, y: 500 });
      } finally {
        dispose();
      }
    } finally {
      Object.defineProperty(globalThis, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
      });
      Object.defineProperty(globalThis, 'innerHeight', {
        value: prevInnerHeight,
        configurable: true,
      });
    }
  });
});

describe('non-live capture session', () => {
  function installCaptureEnv(handler: (url: string) => Promise<Response>) {
    const origFetch = globalThis.fetch;
    const origWebSocket = globalThis.WebSocket;
    let socketCreations = 0;
    const navigatedPaths: string[] = [];

    class StubSocket {
      constructor() {
        socketCreations += 1;
      }
      send() {}
      close() {}
    }

    const windowTarget = new EventTarget();
    Object.assign(globalThis, {
      location: { protocol: 'http:', host: '127.0.0.1:43817' },
      history: {
        pushState: (_state: unknown, _unused: string, url: string) => {
          navigatedPaths.push(url);
        },
      },
      PopStateEvent: Event,
      window: Object.assign(windowTarget, {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      }),
      WebSocket: StubSocket,
      fetch: async (input: string | URL | Request) =>
        handler(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url),
    });
    onTestFinished(() => {
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWebSocket;
      Reflect.deleteProperty(globalThis, 'location');
      Reflect.deleteProperty(globalThis, 'history');
      Reflect.deleteProperty(globalThis, 'PopStateEvent');
      Reflect.deleteProperty(globalThis, 'window');
    });
    return {
      socketCreations: () => socketCreations,
      navigatedPaths,
    };
  }

  it('loads the board via GET without opening a WebSocket', async () => {
    const board = createBoardDocument({ title: 'Snapshot' });
    const env = installCaptureEnv(
      async () =>
        new Response(JSON.stringify({ board, selectedIds: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const { session, dispose } = createRoot((disposeRoot) => ({
      session: createSession(board.id, { live: false }),
      dispose: disposeRoot,
    }));
    onTestFinished(dispose);
    flush();

    await vi.waitFor(() => {
      expect(session.board()?.id).toBe(board.id);
    });
    expect(env.socketCreations()).toBe(0);
    expect(env.navigatedPaths).toEqual([]);
  });

  it('surfaces a 404 as session error without redirecting to home', async () => {
    const env = installCaptureEnv(
      async () =>
        new Response(JSON.stringify({ error: 'Board not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const { session, dispose } = createRoot((disposeRoot) => ({
      session: createSession('missing_board', { live: false }),
      dispose: disposeRoot,
    }));
    onTestFinished(dispose);
    flush();

    await vi.waitFor(() => {
      expect(session.error()).toBe('Board not found');
    });
    expect(env.socketCreations()).toBe(0);
    expect(env.navigatedPaths).toEqual([]);
  });
});
