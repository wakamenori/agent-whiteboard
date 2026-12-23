import { z } from 'zod';

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'webp', 'gif'] as const;

export const ImageMimeTypeSchema = z.enum(IMAGE_MIME_TYPES);
export const ImageExtensionSchema = z.enum(IMAGE_EXTENSIONS);
export const AssetIdSchema = z
  .string()
  .regex(/^[a-f0-9]{32}\.(png|jpg|webp|gif)$/, 'invalid asset id');

export const MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 16384;
export const DEFAULT_IMAGE_MAX_SIDE = 480;

export type ImageMimeType = z.infer<typeof ImageMimeTypeSchema>;
export type ImageExtension = z.infer<typeof ImageExtensionSchema>;
export type AssetId = z.infer<typeof AssetIdSchema>;

export interface ImageMetadata {
  mimeType: ImageMimeType;
  ext: ImageExtension;
  width: number;
  height: number;
}

const EXT_TO_MIME: Readonly<Record<ImageExtension, ImageMimeType>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_CHUNK = [0x49, 0x48, 0x44, 0x52] as const;
const VP8_START_CODE = [0x9d, 0x01, 0x2a] as const;
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

export function assetUrl(assetId: AssetId): string {
  return `/api/assets/${assetId}`;
}

export function assetMimeType(assetId: AssetId): ImageMimeType {
  const ext = ImageExtensionSchema.parse(assetId.slice(assetId.lastIndexOf('.') + 1));
  return EXT_TO_MIME[ext];
}

function byteAt(bytes: Uint8Array, offset: number): number {
  return bytes[offset] ?? 0;
}

function matchesBytes(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset + expected.length > bytes.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (byteAt(bytes, offset) << 8) | byteAt(bytes, offset + 1);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return byteAt(bytes, offset) | (byteAt(bytes, offset + 1) << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (
    byteAt(bytes, offset) | (byteAt(bytes, offset + 1) << 8) | (byteAt(bytes, offset + 2) << 16)
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((byteAt(bytes, offset) << 24) |
      (byteAt(bytes, offset + 1) << 16) |
      (byteAt(bytes, offset + 2) << 8) |
      byteAt(bytes, offset + 3)) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (byteAt(bytes, offset) |
      (byteAt(bytes, offset + 1) << 8) |
      (byteAt(bytes, offset + 2) << 16) |
      (byteAt(bytes, offset + 3) << 24)) >>>
    0
  );
}

function isValidDimensions(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION;
}

function parsePng(bytes: Uint8Array): ImageMetadata | null {
  if (bytes.length < 24) return null;
  if (!matchesBytes(bytes, 0, PNG_SIGNATURE) || !matchesBytes(bytes, 12, IHDR_CHUNK)) return null;
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (!isValidDimensions(width, height)) return null;
  return { mimeType: 'image/png', ext: 'png', width, height };
}

function parseGif(bytes: Uint8Array): ImageMetadata | null {
  if (bytes.length < 10) return null;
  if (!matchesAscii(bytes, 0, 'GIF87a') && !matchesAscii(bytes, 0, 'GIF89a')) return null;
  const width = readUint16LE(bytes, 6);
  const height = readUint16LE(bytes, 8);
  if (!isValidDimensions(width, height)) return null;
  return { mimeType: 'image/gif', ext: 'gif', width, height };
}

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9);
}

function nextJpegMarker(
  bytes: Uint8Array,
  start: number,
): { marker: number; nextOffset: number } | null {
  if (bytes[start] !== 0xff) return null;
  let offset = start;
  while (offset < bytes.length && bytes[offset] === 0xff) offset++;
  if (offset >= bytes.length) return null;
  return { marker: byteAt(bytes, offset), nextOffset: offset + 1 };
}

function parseJpegSof(
  bytes: Uint8Array,
  offset: number,
  segmentLength: number,
): ImageMetadata | null {
  if (segmentLength < 7 || offset + 7 > bytes.length) return null;
  const height = readUint16BE(bytes, offset + 3);
  const width = readUint16BE(bytes, offset + 5);
  return isValidDimensions(width, height)
    ? { mimeType: 'image/jpeg', ext: 'jpg', width, height }
    : null;
}

function parseJpeg(bytes: Uint8Array): ImageMetadata | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset < bytes.length) {
    const found = nextJpegMarker(bytes, offset);
    if (!found) return null;
    const { marker, nextOffset } = found;
    if (isStandaloneJpegMarker(marker)) {
      offset = nextOffset;
      continue;
    }
    if (marker === 0xda || marker === 0x00 || nextOffset + 2 > bytes.length) return null;
    const segmentLength = readUint16BE(bytes, nextOffset);
    if (segmentLength < 2) return null;
    if (JPEG_SOF_MARKERS.has(marker)) return parseJpegSof(bytes, nextOffset, segmentLength);
    offset = nextOffset + segmentLength;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (matchesAscii(bytes, 12, 'VP8 ')) {
    if (bytes.length < 30) return null;
    if ((byteAt(bytes, 20) & 1) !== 0 || !matchesBytes(bytes, 23, VP8_START_CODE)) return null;
    return { width: readUint16LE(bytes, 26) & 0x3fff, height: readUint16LE(bytes, 28) & 0x3fff };
  }
  if (matchesAscii(bytes, 12, 'VP8L')) {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = readUint32LE(bytes, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (matchesAscii(bytes, 12, 'VP8X')) {
    if (bytes.length < 30) return null;
    return { width: readUint24LE(bytes, 24) + 1, height: readUint24LE(bytes, 27) + 1 };
  }
  return null;
}

function parseWebp(bytes: Uint8Array): ImageMetadata | null {
  if (bytes.length < 16) return null;
  if (!matchesAscii(bytes, 0, 'RIFF') || !matchesAscii(bytes, 8, 'WEBP')) return null;
  const dims = parseWebpDimensions(bytes);
  if (!dims || !isValidDimensions(dims.width, dims.height)) return null;
  return { mimeType: 'image/webp', ext: 'webp', width: dims.width, height: dims.height };
}

export function inspectImageBytes(bytes: Uint8Array): ImageMetadata | null {
  return parsePng(bytes) ?? parseGif(bytes) ?? parseJpeg(bytes) ?? parseWebp(bytes);
}

export function defaultImageSize(
  naturalWidth: number,
  naturalHeight: number,
  requested?: { width?: number; height?: number },
): { width: number; height: number } {
  const reqWidth = requested?.width;
  const reqHeight = requested?.height;
  if (reqWidth !== undefined && reqHeight !== undefined) {
    return { width: reqWidth, height: reqHeight };
  }
  if (reqWidth !== undefined) {
    return {
      width: reqWidth,
      height: Math.max(1, Math.round((reqWidth * naturalHeight) / naturalWidth)),
    };
  }
  if (reqHeight !== undefined) {
    return {
      width: Math.max(1, Math.round((reqHeight * naturalWidth) / naturalHeight)),
      height: reqHeight,
    };
  }
  if (Math.max(naturalWidth, naturalHeight) <= DEFAULT_IMAGE_MAX_SIDE) {
    return { width: naturalWidth, height: naturalHeight };
  }
  if (naturalWidth >= naturalHeight) {
    return {
      width: DEFAULT_IMAGE_MAX_SIDE,
      height: Math.max(1, Math.round((DEFAULT_IMAGE_MAX_SIDE * naturalHeight) / naturalWidth)),
    };
  }
  return {
    width: Math.max(1, Math.round((DEFAULT_IMAGE_MAX_SIDE * naturalWidth) / naturalHeight)),
    height: DEFAULT_IMAGE_MAX_SIDE,
  };
}
