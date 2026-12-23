import type { IncomingMessage, ServerResponse } from 'node:http';
import { AssetIdSchema, MAX_ASSET_BYTES, type UploadAssetResponse } from '../shared/index';
import { InvalidImageError, type AssetStore } from './store';

const ASSET_ROUTE_PREFIX = '/api/assets/';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readBodyBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Reads an oversized body to its end without keeping it, so the client still receives the 413.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
  }
  if (size > maxBytes) {
    throw new HttpError(413, `request body exceeds ${maxBytes} bytes`);
  }
  return Buffer.concat(chunks);
}

export async function handleAssetUpload(
  req: IncomingMessage,
  assets: AssetStore,
): Promise<{ status: number; body: UploadAssetResponse }> {
  const bytes = await readBodyBuffer(req, MAX_ASSET_BYTES);
  try {
    return { status: 201, body: await assets.save(bytes) };
  } catch (error) {
    if (error instanceof InvalidImageError) {
      throw new HttpError(400, error.message);
    }
    throw error;
  }
}

export async function tryHandleAssetGet(
  req: IncomingMessage,
  res: ServerResponse,
  assets: AssetStore,
  pathname: string,
): Promise<boolean> {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !pathname.startsWith(ASSET_ROUTE_PREFIX)) {
    return false;
  }
  const encodedId = pathname.slice(ASSET_ROUTE_PREFIX.length);
  let assetId: string;
  try {
    assetId = decodeURIComponent(encodedId);
  } catch {
    throw new HttpError(400, 'malformed URL encoding');
  }
  const parsed = AssetIdSchema.safeParse(assetId);
  if (!parsed.success) {
    throw new HttpError(400, 'invalid asset id');
  }
  const asset = await assets.read(parsed.data);
  if (!asset) {
    throw new HttpError(404, `asset "${parsed.data}" does not exist`);
  }
  res.writeHead(200, {
    'content-type': asset.mimeType,
    'content-length': String(asset.bytes.length),
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(asset.bytes);
  }
  return true;
}
