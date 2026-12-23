import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  AssetIdSchema,
  assetMimeType,
  assetUrl,
  BoardOperationError,
  connectorRoute,
  createBoardDocument,
  DEFAULT_IMAGE_MAX_SIDE,
  defaultImageSize,
  hasColor,
  inspectImageBytes,
  isBox,
  isCard,
  isRichTextElement,
  layoutFlow,
  layoutGrid,
  MAX_IMAGE_DIMENSION,
  UploadAssetResponseSchema,
  UpsertElementInputSchema,
  type BoardOperation,
} from '../../src/shared';
import {
  boardWith,
  boxes,
  connector,
  element,
  expectInside,
  expectNoOverlap,
  section,
  sticky,
  T0,
} from './helpers';

const ASSET_PNG = '0123456789abcdef0123456789abcdef.png';
const ASSET_JPG = 'abcdef0123456789abcdef0123456789.jpg';
const ASSET_WEBP = 'fedcba9876543210fedcba9876543210.webp';
const ASSET_GIF = '11112222333344445555666677778888.gif';

function asciiBytes(text: string): number[] {
  return Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
}

function makePng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false);
  buf.set(asciiBytes('IHDR'), 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeGif(version: 'GIF87a' | 'GIF89a', width: number, height: number): Uint8Array {
  const buf = new Uint8Array(10);
  buf.set(asciiBytes(version), 0);
  const view = new DataView(buf.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return buf;
}

function makeJpeg(
  width: number,
  height: number,
  options: { sofMarker?: number; prefixSegments?: number[] } = {},
): Uint8Array {
  const sofMarker = options.sofMarker ?? 0xc0;
  const prefix = options.prefixSegments ?? [];
  const sof = [
    0xff,
    sofMarker,
    0x00,
    0x0b, // segment length = 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
  ];
  return new Uint8Array([0xff, 0xd8, ...prefix, ...sof, 0xff, 0xd9]);
}

function makeWebpVp8(
  width: number,
  height: number,
  options: { keyframe?: boolean } = {},
): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set(asciiBytes('RIFF'), 0);
  buf.set(asciiBytes('WEBP'), 8);
  buf.set(asciiBytes('VP8 '), 12);
  buf[20] = options.keyframe === false ? 0x01 : 0x00;
  buf.set([0x9d, 0x01, 0x2a], 23);
  const view = new DataView(buf.buffer);
  // Set top scale bits to verify 0x3fff masking.
  view.setUint16(26, (width & 0x3fff) | 0xc000, true);
  view.setUint16(28, (height & 0x3fff) | 0x8000, true);
  return buf;
}

function makeWebpVp8l(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(25);
  buf.set(asciiBytes('RIFF'), 0);
  buf.set(asciiBytes('WEBP'), 8);
  buf.set(asciiBytes('VP8L'), 12);
  buf[20] = 0x2f;
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0;
  new DataView(buf.buffer).setUint32(21, bits, true);
  return buf;
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set(asciiBytes('RIFF'), 0);
  buf.set(asciiBytes('WEBP'), 8);
  buf.set(asciiBytes('VP8X'), 12);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

describe('AssetIdSchema and asset helpers', () => {
  it('accepts valid 32-char lowercase hex asset ids with supported extensions', () => {
    for (const id of [ASSET_PNG, ASSET_JPG, ASSET_WEBP, ASSET_GIF]) {
      expect(AssetIdSchema.parse(id)).toBe(id);
      expect(assetUrl(id)).toBe(`/api/assets/${id}`);
    }
    expect(assetMimeType(ASSET_PNG)).toBe('image/png');
    expect(assetMimeType(ASSET_JPG)).toBe('image/jpeg');
    expect(assetMimeType(ASSET_WEBP)).toBe('image/webp');
    expect(assetMimeType(ASSET_GIF)).toBe('image/gif');
  });

  it('rejects traversal, uppercase hex, bad lengths, and unsupported extensions', () => {
    const invalid = [
      '../0123456789abcdef0123456789abcdef.png',
      'dir/0123456789abcdef0123456789abcdef.png',
      '0123456789ABCDEF0123456789abcdef.png',
      '0123456789abcdef0123456789abcde.png', // 31 hex chars
      '0123456789abcdef0123456789abcdef0.png', // 33 hex chars
      '0123456789abcdef0123456789abcdef.jpeg',
      '0123456789abcdef0123456789abcdef.svg',
      '0123456789abcdef0123456789abcdef',
      'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz.png',
    ];
    for (const id of invalid) {
      expect(AssetIdSchema.safeParse(id).success).toBe(false);
    }
  });

  it('validates UploadAssetResponseSchema', () => {
    const payload = {
      assetId: ASSET_PNG,
      mimeType: 'image/png',
      width: 640,
      height: 480,
      sizeBytes: 12345,
      url: assetUrl(ASSET_PNG),
    };
    expect(UploadAssetResponseSchema.parse(payload)).toEqual(payload);
  });
});

describe('inspectImageBytes', () => {
  it('parses PNG headers', () => {
    expect(inspectImageBytes(makePng(800, 600))).toEqual({
      mimeType: 'image/png',
      ext: 'png',
      width: 800,
      height: 600,
    });
    expect(inspectImageBytes(makePng(MAX_IMAGE_DIMENSION, 1))).toEqual({
      mimeType: 'image/png',
      ext: 'png',
      width: MAX_IMAGE_DIMENSION,
      height: 1,
    });
  });

  it('parses GIF87a and GIF89a headers', () => {
    expect(inspectImageBytes(makeGif('GIF87a', 320, 240))).toEqual({
      mimeType: 'image/gif',
      ext: 'gif',
      width: 320,
      height: 240,
    });
    expect(inspectImageBytes(makeGif('GIF89a', 1024, 512))).toEqual({
      mimeType: 'image/gif',
      ext: 'gif',
      width: 1024,
      height: 512,
    });
  });

  it('parses JPEG headers for SOF0, SOF2, APP segments, padding 0xFF, and standalone markers', () => {
    expect(inspectImageBytes(makeJpeg(1280, 720, { sofMarker: 0xc0 }))).toEqual({
      mimeType: 'image/jpeg',
      ext: 'jpg',
      width: 1280,
      height: 720,
    });
    expect(
      inspectImageBytes(
        makeJpeg(640, 480, {
          sofMarker: 0xc2,
          prefixSegments: [
            0xff,
            0xe0,
            0x00,
            0x06,
            0x4a,
            0x46,
            0x49,
            0x46, // APP0 length 6
            0xff,
            0xff,
            0xff,
            0x01, // padding FF + TEM standalone
            0xff,
            0xd0, // RST0 standalone
            0xff,
            0xfe,
            0x00,
            0x04,
            0x61,
            0x62, // COM length 4
          ],
        }),
      ),
    ).toEqual({
      mimeType: 'image/jpeg',
      ext: 'jpg',
      width: 640,
      height: 480,
    });
  });

  it('parses WebP VP8, VP8L, and VP8X headers', () => {
    expect(inspectImageBytes(makeWebpVp8(1024, 768))).toEqual({
      mimeType: 'image/webp',
      ext: 'webp',
      width: 1024,
      height: 768,
    });
    expect(inspectImageBytes(makeWebpVp8l(512, 256))).toEqual({
      mimeType: 'image/webp',
      ext: 'webp',
      width: 512,
      height: 256,
    });
    expect(inspectImageBytes(makeWebpVp8x(2048, 1536))).toEqual({
      mimeType: 'image/webp',
      ext: 'webp',
      width: 2048,
      height: 1536,
    });
  });

  it('rejects invalid, truncated, non-image, zero-dimension, and oversized buffers', () => {
    const cases: Uint8Array[] = [
      new Uint8Array([]),
      new Uint8Array(asciiBytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      new Uint8Array(asciiBytes('not an image at all')),
      makePng(100, 100).subarray(0, 20), // truncated PNG
      makePng(0, 100), // zero width
      makePng(100, 0), // zero height
      makePng(MAX_IMAGE_DIMENSION + 1, 100), // oversized PNG
      makeGif('GIF89a', 100, 100).subarray(0, 8), // truncated GIF
      makeGif('GIF89a', 0, 10),
      makeGif('GIF89a', MAX_IMAGE_DIMENSION + 1, 10),
      new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08]), // SOS before SOF
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xc0]), // segment length < 2
      new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x05, 0x08, 0x00, 0x10]), // SOF too short
      makeJpeg(0, 100),
      makeJpeg(MAX_IMAGE_DIMENSION + 1, 100),
      makeWebpVp8(100, 100, { keyframe: false }),
      makeWebpVp8(100, 100).subarray(0, 26),
      makeWebpVp8(0, 100),
      makeWebpVp8l(100, 100).subarray(0, 22),
      makeWebpVp8x(MAX_IMAGE_DIMENSION + 1, 100),
    ];
    const badPngChunk = makePng(100, 100);
    badPngChunk.set(asciiBytes('IDAT'), 12);
    cases.push(badPngChunk);

    const badVp8lSig = makeWebpVp8l(100, 100);
    badVp8lSig[20] = 0x00;
    cases.push(badVp8lSig);

    const badWebpChunk = makeWebpVp8x(100, 100);
    badWebpChunk.set(asciiBytes('XXXX'), 12);
    cases.push(badWebpChunk);

    for (const sample of cases) {
      expect(inspectImageBytes(sample)).toBeNull();
    }
  });
});

describe('defaultImageSize', () => {
  it('keeps small images at natural dimensions', () => {
    expect(defaultImageSize(200, 120)).toEqual({ width: 200, height: 120 });
    expect(defaultImageSize(DEFAULT_IMAGE_MAX_SIDE, DEFAULT_IMAGE_MAX_SIDE)).toEqual({
      width: DEFAULT_IMAGE_MAX_SIDE,
      height: DEFAULT_IMAGE_MAX_SIDE,
    });
  });

  it('scales large images down to DEFAULT_IMAGE_MAX_SIDE preserving aspect ratio', () => {
    expect(defaultImageSize(1920, 1080)).toEqual({ width: 480, height: 270 });
    expect(defaultImageSize(1080, 1920)).toEqual({ width: 270, height: 480 });
    expect(defaultImageSize(2000, 1)).toEqual({ width: 480, height: 1 });
  });

  it('derives the missing dimension when only width or height is requested', () => {
    expect(defaultImageSize(1600, 900, { width: 320 })).toEqual({ width: 320, height: 180 });
    expect(defaultImageSize(1600, 900, { height: 180 })).toEqual({ width: 320, height: 180 });
  });

  it('preserves both dimensions when both width and height are explicitly requested', () => {
    expect(defaultImageSize(1600, 900, { width: 300, height: 300 })).toEqual({
      width: 300,
      height: 300,
    });
  });
});

describe('applyOperations with image elements', () => {
  it('upserts images with default sizing, auto-placement, and optional alt', () => {
    const board = boardWith(
      sticky('s1', { x: 0, y: 0 }),
      {
        op: 'upsert',
        element: {
          id: 'img1',
          type: 'image',
          assetId: ASSET_PNG,
          naturalWidth: 1920,
          naturalHeight: 1080,
          alt: 'Architecture diagram',
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'img2',
          type: 'image',
          assetId: ASSET_JPG,
          naturalWidth: 200,
          naturalHeight: 150,
          width: 400,
        },
      },
    );

    const img1 = element(board, 'img1', 'image');
    expect(img1.width).toBe(480);
    expect(img1.height).toBe(270);
    expect(img1.alt).toBe('Architecture diagram');
    expect(isBox(img1)).toBe(true);
    expect(hasColor(img1)).toBe(false);
    expect(isCard(img1)).toBe(false);
    expect(isRichTextElement(img1)).toBe(false);

    const img2 = element(board, 'img2', 'image');
    expect(img2.width).toBe(400);
    expect(img2.height).toBe(300);
    expect('alt' in img2).toBe(false);

    expect(hasColor(element(board, 's1', 'sticky'))).toBe(true);
    expectNoOverlap(boxes(board, ['s1', 'img1', 'img2']));
  });

  it('grows ancestor sections when placing an image inside a section', () => {
    const board = boardWith(section('sec1', { x: 0, y: 0, width: 200, height: 150 }), {
      op: 'upsert',
      element: {
        id: 'img1',
        type: 'image',
        assetId: ASSET_WEBP,
        naturalWidth: 600,
        naturalHeight: 400,
        sectionId: 'sec1',
      },
    });
    expectInside(element(board, 'sec1', 'section'), [element(board, 'img1', 'image')]);
  });

  it('updates image spatial, metadata, and section fields', () => {
    const start = boardWith(section('sec1', { x: 0, y: 0, width: 600, height: 500 }), {
      op: 'upsert',
      element: {
        id: 'img1',
        type: 'image',
        assetId: ASSET_PNG,
        naturalWidth: 400,
        naturalHeight: 300,
        x: 10,
        y: 20,
      },
    });
    const { board } = applyOperations(
      start,
      [
        {
          op: 'update',
          id: 'img1',
          patch: {
            x: 50,
            y: 80,
            width: 320,
            height: 240,
            alt: 'Updated caption',
            sectionId: 'sec1',
          },
        },
      ],
      T0,
    );
    const updated = element(board, 'img1', 'image');
    expect(updated).toMatchObject({
      x: 50,
      y: 80,
      width: 320,
      height: 240,
      alt: 'Updated caption',
      sectionId: 'sec1',
    });
  });

  it('rejects color, text, properties, and labelIds on image elements', () => {
    const base = boardWith(
      { op: 'defineProperty', property: { id: 'p1', name: 'Owner', type: 'text' } },
      { op: 'defineLabel', label: { id: 'l1', name: 'UI', color: 'blue' } },
      {
        op: 'upsert',
        element: {
          id: 'img1',
          type: 'image',
          assetId: ASSET_GIF,
          naturalWidth: 100,
          naturalHeight: 100,
        },
      },
    );

    expect(
      UpsertElementInputSchema.safeParse({
        type: 'image',
        assetId: ASSET_GIF,
        naturalWidth: 100,
        naturalHeight: 100,
        color: 'blue',
      }).success,
    ).toBe(false);

    const invalidPatches: Array<Record<string, unknown>> = [
      { color: 'red' },
      { text: 'nope' },
      { properties: { p1: 'Alice' } },
      { labelIds: ['l1'] },
      { addLabelIds: ['l1'] },
      { removeLabelIds: ['l1'] },
    ];
    for (const patch of invalidPatches) {
      const op: BoardOperation = { op: 'update', id: 'img1', patch };
      expect(() => applyOperations(base, [op], T0)).toThrowError(BoardOperationError);
    }
  });

  it('attaches connectors to image boxes and cascades delete when the image is removed', () => {
    const board = boardWith(
      sticky('s1', { x: 0, y: 0 }),
      {
        op: 'upsert',
        element: {
          id: 'img1',
          type: 'image',
          assetId: ASSET_PNG,
          naturalWidth: 300,
          naturalHeight: 200,
          x: 400,
          y: 0,
        },
      },
      connector('c1', 's1', 'img1'),
    );

    const route = connectorRoute(board.elements, element(board, 'c1', 'connector'));
    expect(route).toBeDefined();
    expect(route?.points.length).toBeGreaterThanOrEqual(2);

    const { board: afterDelete, deletedIds } = applyOperations(
      board,
      [{ op: 'delete', id: 'img1' }],
      T0,
    );
    expect(new Set(deletedIds)).toEqual(new Set(['img1', 'c1']));
    expect(afterDelete.elements['img1']).toBeUndefined();
    expect(afterDelete.elements['c1']).toBeUndefined();
  });

  it('positions image elements in layoutFlow and layoutGrid', () => {
    const start = boardWith(
      sticky('s1', { x: 0, y: 0 }),
      {
        op: 'upsert',
        element: {
          id: 'img1',
          type: 'image',
          assetId: ASSET_PNG,
          naturalWidth: 400,
          naturalHeight: 200,
          x: 0,
          y: 0,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'img2',
          type: 'image',
          assetId: ASSET_JPG,
          naturalWidth: 300,
          naturalHeight: 300,
          x: 0,
          y: 0,
        },
      },
      connector('c1', 's1', 'img1'),
      connector('c2', 'img1', 'img2'),
    );

    const flowed = layoutFlow(start, { direction: 'LR' });
    expectNoOverlap(boxes(flowed, ['s1', 'img1', 'img2']));
    expect(element(flowed, 's1', 'sticky').x).toBeLessThan(element(flowed, 'img1', 'image').x);
    expect(element(flowed, 'img1', 'image').x).toBeLessThan(element(flowed, 'img2', 'image').x);

    const gridded = layoutGrid(start, { columns: 2 });
    expectNoOverlap(boxes(gridded, ['s1', 'img1', 'img2']));
    expect(element(gridded, 'img1', 'image').width).toBe(400);
    expect(element(gridded, 'img1', 'image').height).toBe(200);
  });

  it('auto-generates image_ prefixed ids when omitted', () => {
    const empty = createBoardDocument({ title: 'Images' }, T0, 'board_img');
    const { createdIds, board } = applyOperations(
      empty,
      [
        {
          op: 'upsert',
          element: {
            type: 'image',
            assetId: ASSET_PNG,
            naturalWidth: 100,
            naturalHeight: 100,
          },
        },
      ],
      T0,
    );
    expect(createdIds).toHaveLength(1);
    expect(createdIds[0]).toMatch(/^image_/);
    expect(board.elements[createdIds[0]!]?.type).toBe('image');
  });
});
