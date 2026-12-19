import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { z, ZodError } from 'zod';
import {
  ApplyOperationsInputSchema,
  BOARD_SCHEMA_VERSION,
  BoardOperationError,
  CreateBoardInputSchema,
  SCHEMA_VERSION_HEADER,
  UpdateBoardMetaInputSchema,
  type ApplyOperationsResponse,
  type BoardDocument,
  type BoardStateResponse,
  type CreateBoardResponse,
  type DeleteBoardResponse,
  type HealthResponse,
  type ListBoardsResponse,
  type UpdateBoardResponse,
} from '../shared/index';
import { DEFAULT_PORT } from './daemon';
import { SessionHub } from './hub';
import { acquireDataDirLock } from './lock';
import { serveStatic } from './static';
import { BoardStore, resolveDataDir } from './store';
import { startBoardWatcher, type BoardWatcher } from './watcher';

export { DEFAULT_PORT };
const MAX_PORT_FALLBACK_ATTEMPTS = 20;
const MAX_REGISTERED_PORT = 49151;
export const SERVER_VERSION = '0.1.0';
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]'];
const IS_BUILT_MODULE = fileURLToPath(import.meta.url).endsWith('.js');
const DEFAULT_WEB_DIST_DIR = fileURLToPath(
  new URL(IS_BUILT_MODULE ? '../web' : '../../dist/web', import.meta.url),
);

export interface WhiteboardServerOptions {
  /** 0 picks a free port. */
  port?: number;
  /** When true, tries subsequent free ports (then an OS-assigned port) if `port` is already in use. */
  allowPortFallback?: boolean;
  host?: string;
  dataDir?: string;
  webDistDir?: string;
}

export interface WhiteboardServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

type ApiSuccessBody =
  | HealthResponse
  | ListBoardsResponse
  | CreateBoardResponse
  | BoardStateResponse
  | UpdateBoardResponse
  | ApplyOperationsResponse
  | DeleteBoardResponse;

interface ErrorBody {
  error: string;
  code?: string;
  operationIndex?: number;
  issues?: z.core.$ZodIssue[];
}

interface ApiResponse {
  status: number;
  body: ApiSuccessBody;
}

interface ApiErrorResponse {
  status: number;
  body: ErrorBody;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface RouterContext {
  store: BoardStore;
  hub: SessionHub;
  getWatcher: () => BoardWatcher | undefined;
  getBaseUrl: () => string;
}

function readMutationIdHeader(req: IncomingMessage): string | undefined {
  const raw = req.headers['x-wb-mutation-id'];
  return typeof raw === 'string' ? raw : undefined;
}

function assertSchemaVersionHeader(req: IncomingMessage): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const raw = req.headers[SCHEMA_VERSION_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === String(BOARD_SCHEMA_VERSION)) return;
  throw new HttpError(
    409,
    `schema version mismatch: expected ${SCHEMA_VERSION_HEADER}: ${BOARD_SCHEMA_VERSION} (got ${value ?? 'none'}); refresh your browser or update the wb CLI`,
  );
}

function toBoardState(hub: SessionHub, board: BoardDocument): BoardStateResponse {
  // The selection can still name elements that were deleted after the user selected them.
  const selectedIds = hub
    .getSelectedIds(board.id)
    .filter((id) => Object.hasOwn(board.elements, id));
  return { board, selectedIds };
}

async function handleCollectionRoute(
  ctx: RouterContext,
  req: IncomingMessage,
  route: string,
  query: URLSearchParams,
): Promise<ApiResponse | null> {
  switch (route) {
    case 'GET /api/health':
      return ok({
        ok: true,
        version: SERVER_VERSION,
        schemaVersion: BOARD_SCHEMA_VERSION,
        focusedBoardId: ctx.hub.getFocusedBoardId(),
      });
    case 'GET /api/boards': {
      const project = CreateBoardInputSchema.shape.project.parse(query.get('project') ?? undefined);
      return ok({
        boards: await ctx.store.list(project),
        focusedBoardId: ctx.hub.getFocusedBoardId(),
      });
    }
    case 'POST /api/boards': {
      const board = await ctx.store.create(CreateBoardInputSchema.parse(await readJson(req)));
      ctx.getWatcher()?.noteLocalChange(board.id, board);
      return { status: 201, body: { board, url: `${ctx.getBaseUrl()}/b/${board.id}` } };
    }
    case 'GET /api/boards/focused': {
      const focusedId = ctx.hub.getFocusedBoardId();
      if (!focusedId)
        throw new HttpError(404, 'no board is focused; open one in the browser first');
      return ok(toBoardState(ctx.hub, requireBoard(await ctx.store.get(focusedId), focusedId)));
    }
    default:
      return null;
  }
}

async function handleBoardRoute(
  ctx: RouterContext,
  req: IncomingMessage,
  id: string,
  action: string,
): Promise<ApiResponse | null> {
  switch (`${req.method} ${action}`) {
    case 'GET ':
      return ok(toBoardState(ctx.hub, requireBoard(await ctx.store.get(id), id)));
    case 'PATCH ': {
      const mutationId = readMutationIdHeader(req);
      const patch = UpdateBoardMetaInputSchema.parse(await readJson(req));
      const updated = requireBoard(await ctx.store.updateMetaWithPrevious(id, patch), id);
      ctx.getWatcher()?.noteLocalChange(updated.board.id, updated.board);
      ctx.hub.broadcastBoardUpdated(updated.board, mutationId, updated.previousBoard);
      return ok(updated);
    }
    case 'POST /operations': {
      const mutationId = readMutationIdHeader(req);
      const { operations } = ApplyOperationsInputSchema.parse(await readJson(req));
      const result = requireBoard(await ctx.store.applyOperationsWithPrevious(id, operations), id);
      ctx.getWatcher()?.noteLocalChange(result.board.id, result.board);
      ctx.hub.broadcastBoardUpdated(result.board, mutationId, result.previousBoard);
      return ok(result);
    }
    case 'DELETE ':
      requireBoard((await ctx.store.delete(id)) || null, id);
      ctx.getWatcher()?.noteLocalChange(id, null);
      ctx.hub.broadcastBoardDeleted(id);
      return ok({ deleted: true, id });
    default:
      return null;
  }
}

async function routeApiRequest(
  ctx: RouterContext,
  req: IncomingMessage,
  pathname: string,
  query: URLSearchParams,
): Promise<ApiResponse> {
  assertSchemaVersionHeader(req);
  const route = `${req.method} ${pathname}`;
  const collectionResponse = await handleCollectionRoute(ctx, req, route, query);
  if (collectionResponse) return collectionResponse;

  const [, encodedId, action] = /^\/api\/boards\/([^/]+)(\/operations)?$/.exec(pathname) ?? [];
  if (encodedId) {
    const boardResponse = await handleBoardRoute(ctx, req, decodePath(encodedId), action ?? '');
    if (boardResponse) return boardResponse;
  }
  throw new HttpError(404, `no such route: ${route}`);
}

function createHttpServer(
  routerCtx: RouterContext,
  host: string,
  webDistDir: string,
  webSockets: WebSocketServer,
): Server {
  const server = createServer((req, res) => {
    const sendJson = (status: number, body: ApiSuccessBody | ErrorBody): void => {
      res
        .writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(body));
    };
    void (async () => {
      try {
        if (!isTrustedRequest(req, host))
          throw new HttpError(403, 'cross-origin requests are not allowed');
        const { pathname, searchParams } = parseUrl(req);
        const isApi = pathname === '/api' || pathname.startsWith('/api/');
        if (!isApi && (req.method === 'GET' || req.method === 'HEAD')) {
          await serveStatic(res, webDistDir, pathname);
          return;
        }
        const { status, body } = await routeApiRequest(routerCtx, req, pathname, searchParams);
        sendJson(status, body);
      } catch (error) {
        const { status, body } = toErrorResponse(error);
        if (status === 500) console.error(error);
        sendJson(status, body);
      }
    })();
  });

  server.on('upgrade', (req, socket, head) => {
    const isWebSocketPath = req.url === '/ws' || req.url?.startsWith('/ws?');
    if (!isWebSocketPath || !isTrustedRequest(req, host)) {
      socket.end(
        `HTTP/1.1 ${isWebSocketPath ? '403 Forbidden' : '404 Not Found'}\r\nConnection: close\r\n\r\n`,
      );
      return;
    }
    webSockets.handleUpgrade(req, socket, head, (client) => routerCtx.hub.addClient(client));
  });

  return server;
}

function closeHttpServer(
  server: Server,
  webSockets: WebSocketServer,
  watcher?: BoardWatcher,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    watcher?.close();
    server.close((error) => (error ? reject(error) : resolve()));
    for (const client of webSockets.clients) client.terminate();
  });
}

/** Resolves once the server accepts connections and rejects if it cannot listen. */
export async function createWhiteboardServer(
  options: WhiteboardServerOptions = {},
): Promise<WhiteboardServer> {
  const {
    port = DEFAULT_PORT,
    allowPortFallback = false,
    host = '127.0.0.1',
    dataDir,
    webDistDir = DEFAULT_WEB_DIST_DIR,
  } = options;
  const resolvedDataDir = resolveDataDir(dataDir);
  const releaseDataDirLock = await acquireDataDirLock(resolvedDataDir);
  const store = new BoardStore(resolvedDataDir);
  const hub = new SessionHub();
  let watcher: BoardWatcher | undefined;
  const webSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  let url = '';
  const routerCtx: RouterContext = {
    store,
    hub,
    getWatcher: () => watcher,
    getBaseUrl: () => url,
  };
  const server = createHttpServer(routerCtx, host, webDistDir, webSockets);

  try {
    await listenWithFallback(server, host, port, allowPortFallback);
    const { port: boundPort } = server.address() as AddressInfo;
    url = `http://127.0.0.1:${boundPort}`;
    watcher = await startBoardWatcher(store, hub);

    return {
      port: boundPort,
      url,
      /** Lets running requests finish, but does not wait for open WebSockets. */
      close: async () => {
        try {
          await closeHttpServer(server, webSockets, watcher);
        } finally {
          await releaseDataDirLock();
        }
      },
    };
  } catch (error) {
    watcher?.close();
    if (server.listening) {
      await closeHttpServer(server, webSockets).catch(() => undefined);
    }
    await releaseDataDirLock();
    throw error;
  }
}

/**
 * Any website can send requests to a local port. Checking `Origin` keeps other
 * sites from writing to boards or opening a WebSocket, and checking `Host`
 * keeps them from reading boards through DNS rebinding.
 */
function isTrustedRequest(req: IncomingMessage, boundHost: string): boolean {
  const hostUrl = `http://${req.headers.host}`;
  if (!req.headers.host || !URL.canParse(hostUrl)) return false;
  if (
    LOOPBACK_HOSTNAMES.includes(boundHost) &&
    !LOOPBACK_HOSTNAMES.includes(new URL(hostUrl).hostname)
  )
    return false;

  const { origin } = req.headers;
  if (origin === undefined) return true;
  if (!URL.canParse(origin)) return false;
  const { hostname, host } = new URL(origin);
  return LOOPBACK_HOSTNAMES.includes(hostname) || host === new URL(hostUrl).host;
}

function parseUrl(req: IncomingMessage): { pathname: string; searchParams: URLSearchParams } {
  const base = 'http://localhost';
  if (!req.url || !URL.canParse(req.url, base)) throw new HttpError(400, 'malformed URL');
  const { pathname, searchParams } = new URL(req.url, base);
  // API ids are decoded after matching, so an encoded slash cannot change the route.
  return { pathname: pathname.startsWith('/api/') ? pathname : decodePath(pathname), searchParams };
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'malformed URL encoding');
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Reads an oversized body to its end without keeping it, so the client still receives the 413.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES)
    throw new HttpError(413, `request body exceeds ${MAX_BODY_BYTES} bytes`);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw new HttpError(400, `request body is not valid JSON: ${(error as Error).message}`);
  }
}

function listenOnce(server: Server, host: string, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenWithFallback(
  server: Server,
  host: string,
  port: number,
  allowFallback: boolean,
): Promise<void> {
  if (!allowFallback || port === 0) {
    await listenOnce(server, host, port);
    return;
  }

  for (let offset = 0; offset < MAX_PORT_FALLBACK_ATTEMPTS; offset++) {
    const candidate = port + offset;
    if (candidate > MAX_REGISTERED_PORT) break;
    try {
      await listenOnce(server, host, candidate);
      return;
    } catch (error) {
      if (!isPortInUseError(error)) throw error;
    }
  }
  await listenOnce(server, host, 0);
}

function isPortInUseError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'EADDRINUSE' || error.code === 'EACCES')
  );
}

const ok = (body: ApiSuccessBody): ApiResponse => ({ status: 200, body });

function requireBoard<T>(value: T | null, id: string): T {
  if (value === null) throw new HttpError(404, `board "${id}" does not exist`);
  return value;
}

function toErrorResponse(error: unknown): ApiErrorResponse {
  if (error instanceof HttpError) return { status: error.status, body: { error: error.message } };
  if (error instanceof BoardOperationError) {
    const { code, message, operationIndex } = error;
    return {
      status: code === 'NOT_FOUND' ? 404 : 400,
      body: { error: message, code, operationIndex },
    };
  }
  if (error instanceof ZodError)
    return { status: 400, body: { error: z.prettifyError(error), issues: error.issues } };
  return { status: 500, body: { error: error instanceof Error ? error.message : String(error) } };
}
