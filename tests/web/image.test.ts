import { describe, expect, it, onTestFinished } from 'vitest';
import {
  applyOperations,
  BOARD_SCHEMA_VERSION,
  createBoardDocument,
  elementPlainText,
  SCHEMA_VERSION_HEADER,
  type BoardDocument,
  type ImageElement,
  type UploadAssetResponse,
} from '../../src/shared';
import { duplicate, editableTextField, resize } from '../../src/web/board/canvas/actions';
import { buildInsertedImageOps } from '../../src/web/board/canvas/imageOps';
import { watchAssetRecovery } from '../../src/web/board/canvas/ImageBox';
import { extractClipboardImages } from '../../src/web/board/canvas/imageInput';
import { resolveGestureMovePlan } from '../../src/web/board/canvas/gestures';
import { findMatches } from '../../src/web/board/canvas/navigation';
import { resolveShortcut, type ShortcutKeyEvent } from '../../src/web/board/canvas/shortcuts';
import { restore } from '../../src/web/board/state/undo';
import { ApiHttpError, uploadAsset } from '../../src/web/ui/api';

const ASSET_A = '0123456789abcdef0123456789abcdef.png';
const ASSET_B = 'fedcba9876543210fedcba9876543210.jpg';

const SAMPLE_IMAGE: ImageElement = {
  id: 'img_1',
  type: 'image',
  assetId: ASSET_A,
  naturalWidth: 800,
  naturalHeight: 400,
  x: 100,
  y: 200,
  width: 400,
  height: 200,
  sectionId: null,
  zIndex: 1,
  alt: 'System architecture diagram',
};

function makeAsset(overrides: Partial<UploadAssetResponse> = {}): UploadAssetResponse {
  return {
    assetId: ASSET_A,
    mimeType: 'image/png',
    width: 960,
    height: 480,
    sizeBytes: 12345,
    url: `/api/assets/${ASSET_A}`,
    ...overrides,
  };
}

function press(key: string, modifiers: Partial<ShortcutKeyEvent> = {}) {
  return resolveShortcut({
    key,
    code: '',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...modifiers,
  });
}

function apply(doc: BoardDocument, ops: Parameters<typeof applyOperations>[1]): BoardDocument {
  return applyOperations(doc, ops, '2026-01-01T00:00:00.000Z').board;
}

describe('image resize', () => {
  it('preserves aspect ratio and anchors the opposite corner on all corner handles', () => {
    const se = resize(SAMPLE_IMAGE, 'se', { x: 100, y: 10 });
    expect(se).toMatchObject({ x: 100, y: 200, width: 500, height: 250 });

    const nw = resize(SAMPLE_IMAGE, 'nw', { x: -100, y: -10 });
    expect(nw).toMatchObject({ x: 0, y: 150, width: 500, height: 250 });
    expect(nw.x + nw.width).toBe(SAMPLE_IMAGE.x + SAMPLE_IMAGE.width);
    expect(nw.y + nw.height).toBe(SAMPLE_IMAGE.y + SAMPLE_IMAGE.height);

    const ne = resize(SAMPLE_IMAGE, 'ne', { x: 20, y: -100 });
    expect(ne).toMatchObject({ x: 100, y: 100, width: 600, height: 300 });
    expect(ne.x).toBe(SAMPLE_IMAGE.x);
    expect(ne.y + ne.height).toBe(SAMPLE_IMAGE.y + SAMPLE_IMAGE.height);

    const sw = resize(SAMPLE_IMAGE, 'sw', { x: 100, y: 10 });
    expect(sw).toMatchObject({ x: 200, y: 200, width: 300, height: 150 });
    expect(sw.x + sw.width).toBe(SAMPLE_IMAGE.x + SAMPLE_IMAGE.width);
    expect(sw.y).toBe(SAMPLE_IMAGE.y);
  });

  it('resizes freely on corner handles when freeAspect is true (Shift)', () => {
    const stretched = resize(SAMPLE_IMAGE, 'se', { x: 120, y: 10 }, true);
    expect(stretched).toMatchObject({ x: 100, y: 200, width: 520, height: 210 });
  });

  it('resizes freely on edge handles without locking aspect ratio', () => {
    expect(resize(SAMPLE_IMAGE, 'e', { x: 60, y: 99 })).toMatchObject({
      x: 100,
      y: 200,
      width: 460,
      height: 200,
    });
    expect(resize(SAMPLE_IMAGE, 's', { x: 99, y: 50 })).toMatchObject({
      x: 100,
      y: 200,
      width: 400,
      height: 250,
    });
    expect(resize(SAMPLE_IMAGE, 'w', { x: -40, y: 0 })).toMatchObject({
      x: 60,
      y: 200,
      width: 440,
      height: 200,
    });
    expect(resize(SAMPLE_IMAGE, 'n', { x: 0, y: -30 })).toMatchObject({
      x: 100,
      y: 170,
      width: 400,
      height: 230,
    });
  });

  it('clamps minimum side to 32px while preserving aspect ratio for both landscape and portrait', () => {
    const shrunkLandscape = resize(SAMPLE_IMAGE, 'se', { x: -900, y: -900 });
    expect(shrunkLandscape.width).toBe(64);
    expect(shrunkLandscape.height).toBe(32);

    const portrait: ImageElement = { ...SAMPLE_IMAGE, width: 200, height: 400 };
    const shrunkPortrait = resize(portrait, 'nw', { x: 900, y: 900 });
    expect(shrunkPortrait.width).toBe(32);
    expect(shrunkPortrait.height).toBe(64);
    expect(shrunkPortrait.x + shrunkPortrait.width).toBe(portrait.x + portrait.width);
    expect(shrunkPortrait.y + shrunkPortrait.height).toBe(portrait.y + portrait.height);
  });

  it('passes shiftKey through resolveGestureMovePlan to toggle free aspect resize', () => {
    const baseInput = {
      action: {
        type: 'resize' as const,
        pointer: 1,
        start: { x: 0, y: 0 },
        box: SAMPLE_IMAGE,
        corner: 'se',
      },
      current: { x: 100, y: 10 },
      zoom: 1,
      hasActiveOverlay: true,
      toWorld: (p: { x: number; y: number }) => p,
      elements: { [SAMPLE_IMAGE.id]: SAMPLE_IMAGE },
      selection: [SAMPLE_IMAGE.id],
    };

    const locked = resolveGestureMovePlan({ ...baseInput, shiftKey: false });
    expect(locked).toEqual({
      kind: 'preview',
      preview: { [SAMPLE_IMAGE.id]: { ...SAMPLE_IMAGE, width: 500, height: 250 } },
    });

    const free = resolveGestureMovePlan({ ...baseInput, shiftKey: true });
    expect(free).toEqual({
      kind: 'preview',
      preview: { [SAMPLE_IMAGE.id]: { ...SAMPLE_IMAGE, width: 500, height: 210 } },
    });
  });
});

describe('image placement, content, duplication, search, and shortcuts', () => {
  it('centers single image, staggers multiple images, and assigns enclosing sectionId', () => {
    const board = apply(createBoardDocument({ title: 'Board' }, '2026-01-01T00:00:00.000Z'), [
      {
        op: 'upsert',
        element: {
          id: 'sec_1',
          type: 'section',
          title: 'Assets',
          x: 0,
          y: 0,
          width: 600,
          height: 600,
        },
      },
    ]);

    const ops = buildInsertedImageOps(
      board.elements,
      [
        { id: 'image_a', asset: makeAsset({ assetId: ASSET_A, width: 960, height: 480 }) },
        {
          id: 'image_b',
          asset: makeAsset({ assetId: ASSET_B, width: 200, height: 100 }),
          alt: 'Second',
        },
      ],
      { x: 300, y: 300 },
    );
    expect(ops).toEqual([
      {
        op: 'upsert',
        element: {
          id: 'image_a',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 960,
          naturalHeight: 480,
          width: 480,
          height: 240,
          x: 60,
          y: 180,
          sectionId: 'sec_1',
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'image_b',
          type: 'image',
          assetId: ASSET_B,
          naturalWidth: 200,
          naturalHeight: 100,
          width: 200,
          height: 100,
          x: 228,
          y: 278,
          sectionId: 'sec_1',
          alt: 'Second',
        },
      },
    ]);
  });

  it('returns alt text from elementPlainText() and null from editableTextField()', () => {
    expect(elementPlainText(SAMPLE_IMAGE)).toBe('System architecture diagram');
    expect(elementPlainText({ ...SAMPLE_IMAGE, alt: undefined })).toBe('');
    expect(editableTextField(SAMPLE_IMAGE)).toBeNull();
  });

  it('duplicates an image preserving assetId, natural dimensions, and alt offset by +28', () => {
    const board = apply(createBoardDocument({ title: 'Dup' }, '2026-01-01T00:00:00.000Z'), [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 800,
          naturalHeight: 400,
          width: 400,
          height: 200,
          x: 100,
          y: 200,
          alt: 'Wireframe',
        },
      },
    ]);
    const original = board.elements.img_1!;
    const { operations, ids } = duplicate(board.elements, [original], () => 'copy1');
    const after = apply(board, operations);
    expect(ids).toEqual(['image_copy1']);
    expect(after.elements.image_copy1).toMatchObject({
      type: 'image',
      assetId: ASSET_A,
      naturalWidth: 800,
      naturalHeight: 400,
      width: 400,
      height: 200,
      x: 128,
      y: 228,
      alt: 'Wireframe',
    });
  });

  it('maps plain i shortcut to insertImage without hijacking modified keys', () => {
    expect(press('i')).toEqual({ type: 'insertImage' });
    expect(press('I')).toEqual({ type: 'insertImage' });
    expect(press('I', { shiftKey: true })).toBeUndefined();
    expect(press('i', { metaKey: true })).toBeUndefined();
    expect(press('i', { ctrlKey: true })).toBeUndefined();
  });

  it('finds images by alt text in canvas search', () => {
    const board = apply(createBoardDocument({ title: 'Find' }, '2026-01-01T00:00:00.000Z'), [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 400,
          naturalHeight: 200,
          x: 10,
          y: 20,
          alt: 'Database Schema',
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'img_2',
          type: 'image',
          assetId: ASSET_B,
          naturalWidth: 400,
          naturalHeight: 200,
          x: 500,
          y: 20,
        },
      },
    ]);
    expect(findMatches(board.elements, 'schema')).toEqual(['img_1']);
    expect(findMatches(board.elements, 'missing')).toEqual([]);
  });
});

describe('image 3-way undo and redo', () => {
  const empty = createBoardDocument({ title: 'Undo' }, '2026-01-01T00:00:00.000Z');

  it('supports create -> undo -> redo', () => {
    const created = apply(empty, [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 640,
          naturalHeight: 360,
          x: 50,
          y: 60,
          width: 320,
          height: 180,
        },
      },
    ]);

    const undoOps = restore(created, empty, created);
    const afterUndo = apply(created, undoOps);
    expect(afterUndo.elements.img_1).toBeUndefined();

    const redoOps = restore(empty, created, afterUndo);
    const afterRedo = apply(afterUndo, redoOps);
    expect(afterRedo.elements.img_1).toMatchObject({
      type: 'image',
      assetId: ASSET_A,
      naturalWidth: 640,
      naturalHeight: 360,
      width: 320,
      height: 180,
      x: 50,
      y: 60,
    });
  });

  it('undoes resize while preserving a concurrent external alt edit', () => {
    const initial = apply(empty, [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 640,
          naturalHeight: 320,
          x: 100,
          y: 100,
          width: 320,
          height: 160,
        },
      },
    ]);
    const resized = apply(initial, [
      { op: 'update', id: 'img_1', patch: { width: 480, height: 240 } },
    ]);
    const withExternalAlt = apply(resized, [
      { op: 'update', id: 'img_1', patch: { alt: 'Updated externally' } },
    ]);

    const undoOps = restore(resized, initial, withExternalAlt);
    const undone = apply(withExternalAlt, undoOps);
    expect(undone.elements.img_1).toMatchObject({
      width: 320,
      height: 160,
      alt: 'Updated externally',
    });
  });

  it('undoes alt text edits back to empty/unset', () => {
    const initial = apply(empty, [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 400,
          naturalHeight: 300,
          x: 0,
          y: 0,
        },
      },
    ]);
    const edited = apply(initial, [{ op: 'update', id: 'img_1', patch: { alt: 'Mockup v1' } }]);

    const undoOps = restore(edited, initial, edited);
    const undone = apply(edited, undoOps);
    expect((undone.elements.img_1 as ImageElement).alt ?? '').toBe('');
  });

  it('undoes deleting an image and restores attached connectors', () => {
    const withLink = apply(empty, [
      {
        op: 'upsert',
        element: {
          id: 'img_1',
          type: 'image',
          assetId: ASSET_A,
          naturalWidth: 400,
          naturalHeight: 200,
          x: 0,
          y: 0,
          alt: 'Screenshot',
        },
      },
      {
        op: 'upsert',
        element: { id: 'note_1', type: 'sticky', text: 'Note', x: 500, y: 0 },
      },
      {
        op: 'upsert',
        element: {
          id: 'edge_1',
          type: 'connector',
          start: { kind: 'box', id: 'img_1' },
          end: { kind: 'box', id: 'note_1' },
          label: 'refers to',
        },
      },
    ]);
    const deleted = apply(withLink, [{ op: 'delete', id: 'img_1' }]);
    expect(deleted.elements.img_1).toBeUndefined();
    expect(deleted.elements.edge_1).toBeUndefined();

    const undoOps = restore(deleted, withLink, deleted);
    const restored = apply(deleted, undoOps);
    expect(restored.elements.img_1).toMatchObject({
      type: 'image',
      assetId: ASSET_A,
      alt: 'Screenshot',
    });
    expect(restored.elements.edge_1).toMatchObject({
      type: 'connector',
      start: { kind: 'box', id: 'img_1' },
      end: { kind: 'box', id: 'note_1' },
      label: 'refers to',
    });
  });
});

describe('uploadAsset API client', () => {
  it('posts raw image bytes with schema header and parses response', async () => {
    const origFetch = globalThis.fetch;
    let capturedInit: RequestInit | undefined;
    let capturedUrl = '';
    const payload = makeAsset();
    globalThis.fetch = async (input, init) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      capturedInit = init;
      return new Response(JSON.stringify(payload), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    };
    onTestFinished(() => {
      globalThis.fetch = origFetch;
    });

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const result = await uploadAsset(blob);
    expect(result).toEqual(payload);
    expect(capturedUrl).toBe('/api/assets');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.headers).toEqual({
      [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
      'Content-Type': 'image/png',
    });
    expect(capturedInit?.body).toBe(blob);
  });

  it('throws ApiHttpError with server error message on failure', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: 'Image exceeds limit' }), {
        status: 413,
        headers: { 'content-type': 'application/json' },
      });
    onTestFinished(() => {
      globalThis.fetch = origFetch;
    });

    await expect(uploadAsset(new Blob(['bad'], { type: 'image/png' }))).rejects.toEqual(
      new ApiHttpError(413, 'Image exceeds limit'),
    );
  });
});

describe('extractClipboardImages', () => {
  it('extracts standard image items, typeless image filenames, and HTML data-URI images', () => {
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', {
      type: 'image/png',
    });
    const fromItem = extractClipboardImages({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [],
      getData: () => '',
    } as unknown as DataTransfer);
    expect(fromItem).toEqual([pngFile]);

    const typelessPng = new File([new Uint8Array([137, 80, 78, 71])], 'FinderCopy.PNG', {
      type: '',
    });
    const fromTypeless = extractClipboardImages({
      items: [{ kind: 'file', type: '', getAsFile: () => typelessPng }],
      files: [],
      getData: () => '',
    } as unknown as DataTransfer);
    expect(fromTypeless).toEqual([typelessPng]);

    const fromHtml = extractClipboardImages({
      items: [],
      files: [],
      getData: (mime: string) =>
        mime === 'text/html' ? '<img src="data:image/png;base64,iVBORw0KGgo=" alt="clip">' : '',
    } as unknown as DataTransfer);
    expect(fromHtml).toHaveLength(1);
    expect(fromHtml[0]?.type).toBe('image/png');
    expect(fromHtml[0]?.size).toBe(8);
  });
});

describe('watchAssetRecovery', () => {
  it('retries failed asset probes until the asset becomes available and stops on cancel', async () => {
    let calls = 0;
    let recovered = 0;
    const stop = watchAssetRecovery(
      '/api/assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png',
      () => {
        recovered += 1;
      },
      {
        baseMs: 5,
        maxMs: 10,
        probe: async () => {
          calls += 1;
          return calls >= 3;
        },
      },
    );
    onTestFinished(stop);

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(calls).toBe(3);
    expect(recovered).toBe(1);

    let cancelledCalls = 0;
    const stopEarly = watchAssetRecovery(
      '/api/assets/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png',
      () => {
        recovered += 1;
      },
      {
        baseMs: 25,
        maxMs: 25,
        probe: async () => {
          cancelledCalls += 1;
          return false;
        },
      },
    );
    stopEarly();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(cancelledCalls).toBe(0);
    expect(recovered).toBe(1);
  });
});
