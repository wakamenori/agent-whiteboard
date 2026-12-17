import { WebSocket, type RawData } from 'ws';
import {
  WsClientMessageSchema,
  type AppliedMutationSnapshot,
  type BoardDocument,
  type WsClientMessage,
  type WsServerMessage,
} from '../shared/index';

export type AppliedMutationLookup = (
  boardId: string,
  mutationId: string,
) => AppliedMutationSnapshot | undefined;

/** Live state that is never persisted: who watches which board, what is selected, and which board is focused. */
export class SessionHub {
  private readonly subscribersByBoard = new Map<string, Set<WebSocket>>();
  private readonly selectionByBoard = new Map<string, string[]>();
  private focusedBoardId: string | null = null;

  constructor(private readonly lookupAppliedMutation?: AppliedMutationLookup) {}

  addClient(socket: WebSocket): void {
    socket.on('message', (data) => {
      const message = parseClientMessage(data);
      if (message) this.handleMessage(socket, message);
      else console.error('ignored an invalid WebSocket message');
    });
    // `ws` closes the socket after an error, but an unhandled 'error' event would end the process.
    socket.on('error', (error) => console.error(`WebSocket error: ${error.message}`));
    socket.on('close', () => {
      for (const [boardId, subscribers] of this.subscribersByBoard) {
        subscribers.delete(socket);
        if (subscribers.size === 0) this.subscribersByBoard.delete(boardId);
      }
    });
  }

  broadcastBoardUpdated(
    board: BoardDocument,
    mutationId?: string,
    previousBoard?: BoardDocument,
  ): void {
    this.broadcast(board.id, {
      type: 'board:updated',
      board,
      ...(mutationId ? { mutationId, ...(previousBoard ? { previousBoard } : {}) } : {}),
    });
  }

  broadcastBoardDeleted(boardId: string): void {
    this.broadcast(boardId, { type: 'board:deleted', boardId });
    this.selectionByBoard.delete(boardId);
    if (this.focusedBoardId === boardId) this.focusedBoardId = null;
  }

  getSelectedIds(boardId: string): string[] {
    return this.selectionByBoard.get(boardId) ?? [];
  }

  getFocusedBoardId(): string | null {
    return this.focusedBoardId;
  }

  private handleMessage(socket: WebSocket, message: WsClientMessage): void {
    switch (message.type) {
      case 'subscribe': {
        const { boardId, pendingMutationId } = message;
        const subscribers = this.subscribersByBoard.get(boardId) ?? new Set();
        this.subscribersByBoard.set(boardId, subscribers.add(socket));
        if (pendingMutationId) {
          const appliedMutation = this.lookupAppliedMutation?.(boardId, pendingMutationId);
          if (appliedMutation) {
            send(socket, { type: 'mutation:applied', boardId, appliedMutation });
          }
        }
        const selectedIds = this.getSelectedIds(boardId);
        if (selectedIds.length > 0)
          send(socket, { type: 'selection:updated', boardId, selectedIds });
        break;
      }
      case 'selection': {
        const { boardId, selectedIds } = message;
        this.selectionByBoard.set(boardId, selectedIds);
        // An echo could arrive after the sender has already selected something else.
        this.broadcast(boardId, { type: 'selection:updated', boardId, selectedIds }, socket);
        break;
      }
      case 'focus':
        this.focusedBoardId = message.boardId;
        break;
    }
  }

  private broadcast(boardId: string, message: WsServerMessage, except?: WebSocket): void {
    for (const socket of this.subscribersByBoard.get(boardId) ?? []) {
      if (socket !== except) send(socket, message);
    }
  }
}

function rawDataToText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function parseClientMessage(data: RawData): WsClientMessage | null {
  try {
    return WsClientMessageSchema.parse(JSON.parse(rawDataToText(data)));
  } catch {
    return null;
  }
}

function send(socket: WebSocket, message: WsServerMessage): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
