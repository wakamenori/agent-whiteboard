import type { z } from 'zod';
import {
  BOARD_SCHEMA_VERSION,
  SCHEMA_VERSION_HEADER,
  UploadAssetResponseSchema,
  type UploadAssetResponse,
  type WsClientMessage,
} from '../../shared';

export class ApiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiHttpError && error.status === 404;
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as Record<string, unknown>).message;
    if (typeof nested === 'string') return nested;
  }
  if (typeof record.message === 'string') return record.message;
  if (typeof record.error === 'string') return record.error;
  return undefined;
}

async function parseApiResponse<S extends z.ZodType>(
  response: Response,
  schema: S,
): Promise<z.output<S>> {
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiHttpError(
      response.status,
      extractErrorMessage(result) ?? (response.statusText || `HTTP ${response.status}`),
    );
  }
  return schema.parse(result);
}

export async function api<S extends z.ZodType>(
  url: string,
  schema: S,
  method = 'GET',
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<z.output<S>> {
  const response = await fetch(url, {
    method,
    headers: {
      ...(method !== 'GET' && method !== 'HEAD'
        ? { [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION) }
        : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  return parseApiResponse(response, schema);
}

export async function uploadAsset(file: Blob): Promise<UploadAssetResponse> {
  const response = await fetch('/api/assets', {
    method: 'POST',
    headers: {
      [SCHEMA_VERSION_HEADER]: String(BOARD_SCHEMA_VERSION),
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: file,
  });
  return parseApiResponse(response, UploadAssetResponseSchema);
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to reach the whiteboard server';
}

export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function createReconnectingSocket(
  onOpen: () => void,
  onMessage: (ev: MessageEvent) => void,
  onDisconnect: () => void,
) {
  let socket: WebSocket | undefined;
  let timer = 0;
  let retry = 500;
  const open = () => {
    socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    );
    socket.onopen = () => {
      retry = 500;
      onOpen();
    };
    socket.onmessage = onMessage;
    socket.onclose = () => {
      onDisconnect();
      if (retry < 0) return;
      timer = window.setTimeout(open, retry);
      retry = Math.min(retry * 2, 15000);
    };
  };
  return {
    open,
    send: (msg: WsClientMessage) =>
      socket?.readyState === WebSocket.OPEN ? (socket.send(JSON.stringify(msg)), true) : false,
    dispose: () => {
      retry = -1;
      window.clearTimeout(timer);
      socket?.close();
    },
  };
}
