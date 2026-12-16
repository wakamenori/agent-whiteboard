import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

/** Serves the built web client. Paths without an extension are client-side routes and get `index.html`. */
export async function serveStatic(
  res: ServerResponse,
  webDistDir: string,
  pathname: string,
): Promise<void> {
  const root = path.resolve(webDistDir);
  const requested = path.join(root, pathname);
  const isRoute = path.extname(requested) === '';
  const file = isRoute ? path.join(root, 'index.html') : requested;

  const content =
    file.startsWith(root + path.sep) && !file.includes('\0') ? await readIfExists(file) : null;
  if (content) {
    const contentType =
      CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-cache' }).end(content);
    return;
  }
  const message = isRoute
    ? `The web UI is not built: ${file} does not exist. Run "pnpm build" and reload.\n`
    : 'Not found\n';
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end(message);
}

async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(String(error.code))
    ) {
      return null;
    }
    throw error;
  }
}
