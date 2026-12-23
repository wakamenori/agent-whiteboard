import { spawn } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { AssetStore, InvalidImageError } from '../../src/server/store';
import {
  BOARD_SCHEMA_VERSION,
  MAX_ASSET_BYTES,
  SCHEMA_VERSION_HEADER,
  UploadAssetResponseSchema,
  type BoardDocument,
  type UploadAssetResponse,
} from '../../src/shared';
import { makeTempDir, startTestServer } from './helpers';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'src/cli/index.ts');

vi.setConfig({ testTimeout: 30_000 });

function makePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(10);
  buf.write('GIF89a', 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function makeJpeg(width: number, height: number): Buffer {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9,
  ]);
}

function makeWebpLossless(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(17, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(packed >>> 0, 21);
  return buf;
}

async function runCli(args: string[], env: Record<string, string>, stdin = '') {
  const { WB_SERVER_URL: _url, WB_PORT: _port, WB_DATA_DIR: _dir, ...inherited } = process.env;
  const child = spawn(process.execPath, ['--import', TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: PACKAGE_ROOT,
    env: { ...inherited, ...env },
  });
  child.stdin.on('error', () => undefined).end(stdin);
  const [stdout, stderr, code] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    ),
  ]);
  return { stdout, stderr, code };
}

async function wb<T = Record<string, unknown>>(
  args: string[],
  env: Record<string, string>,
  stdin = '',
): Promise<T> {
  const { stdout, stderr, code } = await runCli(args, env, stdin);
  expect({ args, code, stderr }).toEqual({ args, code: 0, stderr: '' });
  return JSON.parse(stdout) as T;
}

async function wbError(
  args: string[],
  env: Record<string, string>,
): Promise<{ exitCode: number | null; error: string }> {
  const { stdout, stderr, code } = await runCli(args, env);
  expect({ args, stdout }).toEqual({ args, stdout: '' });
  return { exitCode: code, ...(JSON.parse(stderr) as { error: string }) };
}

describe('AssetStore', () => {
  it('saves, deduplicates, and reads supported image formats without leaving temp files', async () => {
    const dataDir = await makeTempDir();
    const store = new AssetStore(dataDir);
    const png = makePng(320, 200);

    const first = await store.save(png);
    const second = await store.save(png);
    expect(UploadAssetResponseSchema.parse(first)).toEqual(second);
    expect(first).toMatchObject({
      mimeType: 'image/png',
      width: 320,
      height: 200,
      sizeBytes: png.length,
      url: `/api/assets/${first.assetId}`,
    });
    expect(await readdir(store.assetsDir)).toEqual([first.assetId]);

    const loaded = await store.read(first.assetId);
    expect(loaded).toEqual({ bytes: png, mimeType: 'image/png' });
    expect(await store.read('0123456789abcdef0123456789abcdef.png')).toBeNull();
    expect(await store.read('../escape.png')).toBeNull();
  });

  it('rejects empty, oversized, and unsupported bytes with InvalidImageError', async () => {
    const store = new AssetStore(await makeTempDir());
    await expect(store.save(Buffer.alloc(0))).rejects.toThrow(InvalidImageError);
    await expect(store.save(Buffer.alloc(MAX_ASSET_BYTES + 1))).rejects.toThrow(InvalidImageError);
    await expect(store.save(Buffer.from('<svg></svg>'))).rejects.toThrow(InvalidImageError);
  });
});

describe('HTTP asset routes', () => {
  it('uploads PNG, JPEG, GIF, and WebP assets, deduplicates, and serves GET/HEAD with security headers', async () => {
    const { url, dataDir } = await startTestServer();
    const cases = [
      { bytes: makePng(640, 480), mimeType: 'image/png', ext: 'png', width: 640, height: 480 },
      { bytes: makeJpeg(800, 600), mimeType: 'image/jpeg', ext: 'jpg', width: 800, height: 600 },
      { bytes: makeGif(120, 90), mimeType: 'image/gif', ext: 'gif', width: 120, height: 90 },
      {
        bytes: makeWebpLossless(300, 150),
        mimeType: 'image/webp',
        ext: 'webp',
        width: 300,
        height: 150,
      },
    ] as const;

    const uploadedIds: string[] = [];
    for (const item of cases) {
      const postRes = await fetch(`${url}/api/assets`, {
        method: 'POST',
        headers: {
          [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
          'content-type': 'application/octet-stream',
        },
        body: new Uint8Array(item.bytes),
      });
      expect(postRes.status).toBe(201);
      const uploaded = UploadAssetResponseSchema.parse(await postRes.json());
      expect(uploaded.assetId.endsWith(`.${item.ext}`)).toBe(true);
      expect(uploaded.mimeType).toBe(item.mimeType);
      expect(uploaded.width).toBe(item.width);
      expect(uploaded.height).toBe(item.height);
      expect(uploaded.sizeBytes).toBe(item.bytes.length);
      expect(uploaded.url).toBe(`/api/assets/${uploaded.assetId}`);
      uploadedIds.push(uploaded.assetId);

      // Re-uploading the same bytes returns the same assetId and does not duplicate files.
      const dupRes = await fetch(`${url}/api/assets`, {
        method: 'POST',
        headers: {
          [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
          'content-type': 'application/octet-stream',
        },
        body: new Uint8Array(item.bytes),
      });
      expect(dupRes.status).toBe(201);
      expect(await dupRes.json()).toEqual(uploaded);

      const getRes = await fetch(`${url}${uploaded.url}`);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('content-type')).toBe(item.mimeType);
      expect(getRes.headers.get('content-length')).toBe(String(item.bytes.length));
      expect(getRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(getRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(Buffer.from(await getRes.arrayBuffer())).toEqual(item.bytes);

      const headRes = await fetch(`${url}${uploaded.url}`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-type')).toBe(item.mimeType);
      expect(headRes.headers.get('content-length')).toBe(String(item.bytes.length));
      expect(headRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(headRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(headRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    }

    const storedFiles = await readdir(path.join(dataDir, 'assets'));
    expect(storedFiles.sort()).toEqual([...uploadedIds].sort());
  });

  it('enforces validation, schema version, origin checks, and 404/400 error responses', async () => {
    const { url } = await startTestServer();
    const png = makePng(100, 100);

    // Missing schema version header -> 409
    const noVersion = await fetch(`${url}/api/assets`, {
      method: 'POST',
      body: new Uint8Array(png),
    });
    expect(noVersion.status).toBe(409);

    // Cross-origin POST -> 403
    const crossPost = await fetch(`${url}/api/assets`, {
      method: 'POST',
      headers: {
        [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
        origin: 'https://evil.example',
      },
      body: new Uint8Array(png),
    });
    expect(crossPost.status).toBe(403);

    // Corrupt / unsupported image -> 400
    const badImage = await fetch(`${url}/api/assets`, {
      method: 'POST',
      headers: { [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION) },
      body: 'not an image',
    });
    expect(badImage.status).toBe(400);
    expect(await badImage.json()).toMatchObject({ error: expect.stringContaining('unsupported') });

    // Oversized body -> 413
    const oversized = await fetch(`${url}/api/assets`, {
      method: 'POST',
      headers: { [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION) },
      body: new Uint8Array(MAX_ASSET_BYTES + 1),
    });
    expect(oversized.status).toBe(413);

    // Upload valid asset, then test cross-origin GET -> 403
    const uploaded = UploadAssetResponseSchema.parse(
      await (
        await fetch(`${url}/api/assets`, {
          method: 'POST',
          headers: { [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION) },
          body: new Uint8Array(png),
        })
      ).json(),
    );
    const crossGet = await fetch(`${url}${uploaded.url}`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(crossGet.status).toBe(403);

    // Unknown valid assetId -> 404 JSON error
    const missing = await fetch(`${url}/api/assets/0123456789abcdef0123456789abcdef.png`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/json');
    expect(await missing.json()).toMatchObject({
      error: expect.stringContaining('does not exist'),
    });

    // Encoded path traversal attempt -> 400 JSON error
    const traversal = await fetch(`${url}/api/assets/..%2F..%2Fetc%2Fpasswd`);
    expect(traversal.status).toBe(400);
    expect(traversal.headers.get('content-type')).toContain('application/json');
    expect(await traversal.json()).toMatchObject({ error: expect.any(String) });
  });
});

describe('CLI image commands', () => {
  it('supports wb upload, wb image, wb get (--summary/--text-only), wb search, and wb apply', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const workDir = await makeTempDir();
    const pngPath = path.join(workDir, 'diagram.png');
    const gifPath = path.join(workDir, 'badge.gif');
    await writeFile(pngPath, makePng(960, 480));
    await writeFile(gifPath, makeGif(120, 80));

    // wb upload
    const uploaded = UploadAssetResponseSchema.parse(
      await wb<UploadAssetResponse>(['upload', pngPath], env),
    );
    expect(uploaded.mimeType).toBe('image/png');
    expect(uploaded.width).toBe(960);
    expect(uploaded.height).toBe(480);

    // Create board and a section
    const { board } = await wb<{ board: BoardDocument }>(
      ['create', '--title', 'Images', '--no-project'],
      env,
    );
    await wb(
      ['apply', board.id, '--summary'],
      env,
      JSON.stringify([
        { op: 'upsert', element: { type: 'section', id: 'sec1', title: 'Specs' } },
        { op: 'upsert', element: { type: 'sticky', id: 'note1', text: 'See diagram' } },
      ]),
    );

    // wb image --summary
    const summaryPlaced = await wb<{
      createdIds: string[];
      deletedIds: string[];
      assetId: string;
      width: number;
      height: number;
    }>(['image', board.id, pngPath, '--id', 'img1', '--alt', 'Arch diagram', '--summary'], env);
    expect(summaryPlaced).toEqual({
      createdIds: ['img1'],
      deletedIds: [],
      assetId: uploaded.assetId,
      width: 480,
      height: 240,
    });

    // wb image full output with explicit placement and section, without --alt
    const fullPlaced = await wb<{
      board: BoardDocument;
      createdIds: string[];
      deletedIds: string[];
      asset: UploadAssetResponse;
    }>(
      [
        'image',
        board.id,
        gifPath,
        '--id',
        'img2',
        '--x',
        '50',
        '--y',
        '75',
        '--width',
        '180',
        '--height',
        '120',
        '--section',
        'sec1',
      ],
      env,
    );
    expect(fullPlaced.createdIds).toEqual(['img2']);
    expect(fullPlaced.asset.mimeType).toBe('image/gif');
    expect(fullPlaced.board.elements.img2).toMatchObject({
      type: 'image',
      x: 50,
      y: 75,
      width: 180,
      height: 120,
      sectionId: 'sec1',
      assetId: fullPlaced.asset.assetId,
      naturalWidth: 120,
      naturalHeight: 80,
    });

    // wb get --summary
    const getSummary = await wb<{
      board: { elements: Record<string, Record<string, unknown>> };
    }>(['get', board.id, '--summary'], env);
    expect(getSummary.board.elements.img1).toMatchObject({
      type: 'image',
      assetId: uploaded.assetId,
      naturalWidth: 960,
      naturalHeight: 480,
      width: 480,
      height: 240,
      alt: 'Arch diagram',
    });
    expect(getSummary.board.elements.img2).not.toHaveProperty('alt');

    // wb get --text-only
    const getText = await wb<{ board: { elements: Record<string, string> } }>(
      ['get', board.id, '--text-only'],
      env,
    );
    expect(getText.board.elements.img1).toBe('Arch diagram');
    expect(getText.board.elements.img2).toBe('');

    // wb search matches image alt
    const searchRes = await wb<{
      board: { elements: Record<string, { type: string; text: string }> };
    }>(['search', 'diagram', '--board', board.id], env);
    expect(searchRes.board.elements.img1).toEqual({
      type: 'image',
      text: 'Arch diagram',
    });
    expect(searchRes.board.elements.note1).toEqual({
      type: 'sticky',
      text: 'See diagram',
    });

    // wb apply updating alt and connecting a sticky to img1
    const applied = await wb<{ board: BoardDocument; createdIds: string[] }>(
      ['apply', board.id],
      env,
      JSON.stringify([
        { op: 'update', id: 'img1', patch: { alt: 'Updated architecture' } },
        {
          op: 'upsert',
          element: {
            type: 'connector',
            id: 'edge1',
            start: { kind: 'box', id: 'note1' },
            end: { kind: 'box', id: 'img1' },
            label: 'explains',
          },
        },
      ]),
    );
    expect(applied.createdIds).toEqual(['edge1']);
    expect(applied.board.elements.img1).toMatchObject({
      type: 'image',
      alt: 'Updated architecture',
    });
    expect(applied.board.elements.edge1).toMatchObject({
      type: 'connector',
      start: { kind: 'box', id: 'note1' },
      end: { kind: 'box', id: 'img1' },
    });
  });

  it('rejects bad arguments and invalid files for wb upload and wb image', async () => {
    const { url } = await startTestServer();
    const env = { WB_SERVER_URL: url };
    const workDir = await makeTempDir();
    const badPath = path.join(workDir, 'bad.txt');
    await writeFile(badPath, 'not an image');

    expect((await wbError(['upload'], env)).exitCode).toBe(2);
    expect((await wbError(['upload', badPath, 'extra'], env)).exitCode).toBe(2);
    expect((await wbError(['upload', path.join(workDir, 'missing.png')], env)).exitCode).toBe(1);
    expect((await wbError(['upload', badPath], env)).exitCode).toBe(1);

    expect((await wbError(['image'], env)).exitCode).toBe(2);
    expect((await wbError(['image', 'board_1'], env)).exitCode).toBe(2);
    expect((await wbError(['image', 'board_1', badPath, '--x', 'nope'], env)).exitCode).toBe(2);
    expect((await wbError(['image', 'board_1', badPath, '--width', '0'], env)).exitCode).toBe(2);
  });
});
