import { watch, type FSWatcher } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { BoardDocumentSchema, BoardIdSchema, type BoardDocument } from '../shared/index';
import type { SessionHub } from './hub';
import type { BoardStore } from './store';

const BOARD_FILE_SUFFIX = '.json';

function boardSnapshot(board: BoardDocument): string {
  return JSON.stringify(BoardDocumentSchema.parse(board));
}

export interface BoardWatcher {
  noteLocalChange(boardId: string, board: BoardDocument | null): void;
  close(): void;
}

function extractWatchedBoardId(filename: string | Buffer | null): string | null {
  if (!filename) return null;
  const name = filename.toString();
  if (!name.endsWith(BOARD_FILE_SUFFIX)) return null;
  const id = name.slice(0, -BOARD_FILE_SUFFIX.length);
  return BoardIdSchema.safeParse(id).success ? id : null;
}

async function syncBoardFromDisk(
  store: BoardStore,
  hub: SessionHub,
  lastBroadcast: Map<string, string | null>,
  isClosed: () => boolean,
  id: string,
): Promise<void> {
  if (isClosed()) return;
  try {
    const board = await store.get(id);
    if (isClosed()) return;
    if (board) {
      const snapshot = boardSnapshot(board);
      if (lastBroadcast.get(id) === snapshot) return;
      lastBroadcast.set(id, snapshot);
      hub.broadcastBoardUpdated(board);
    } else if (lastBroadcast.get(id) !== null) {
      lastBroadcast.set(id, null);
      hub.broadcastBoardDeleted(id);
    }
  } catch {
    // Ignore transient partial/corrupt files while a cloud sync client is mid-write.
  }
}

/**
 * Watches `<dataDir>/boards/` so external edits (e.g. iCloud Drive or Google Drive
 * syncing a board JSON from another machine) push live updates to open browsers.
 */
export async function startBoardWatcher(
  store: BoardStore,
  hub: SessionHub,
  debounceMs = 120,
): Promise<BoardWatcher> {
  await mkdir(store.boardsDir, { recursive: true });
  const timers = new Map<string, NodeJS.Timeout>();
  const lastBroadcast = new Map<string, string | null>();
  let closed = false;

  const watcher: FSWatcher = watch(
    store.boardsDir,
    { persistent: false },
    (_eventType, filename) => {
      if (closed) return;
      const id = extractWatchedBoardId(filename);
      if (!id) return;
      const existing = timers.get(id);
      if (existing) clearTimeout(existing);
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          void syncBoardFromDisk(store, hub, lastBroadcast, () => closed, id);
        }, debounceMs),
      );
    },
  );

  watcher.on('error', (error) => {
    if (!closed) console.error(`board watcher error: ${error.message}`);
  });

  return {
    noteLocalChange(boardId: string, board: BoardDocument | null) {
      lastBroadcast.set(boardId, board ? boardSnapshot(board) : null);
    },
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      watcher.close();
    },
  };
}
