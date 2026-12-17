import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import {
  applyBoardMetaPatch,
  applyOperations,
  BoardDocumentSchema,
  BoardIdSchema,
  createBoardDocument,
  toBoardSummary,
  type AppliedMutationSnapshot,
  type ApplyOperationsResult,
  type BoardDocument,
  type BoardOperation,
  type BoardSummary,
  type CreateBoardInput,
  type UpdateBoardMetaInput,
} from '../shared/index';

const BOARD_FILE_SUFFIX = '.json';

export function resolveDataDir(dataDir?: string): string {
  return path.resolve(
    dataDir || process.env.WB_DATA_DIR || path.join(os.homedir(), '.agent-whiteboard'),
  );
}

/**
 * One JSON file per board. Methods return null (or false) for a board that
 * does not exist and throw a `ZodError` for an id that could never exist.
 */
export class BoardStore {
  private static readonly MAX_APPLIED_MUTATIONS_PER_BOARD = 64;
  private static readonly MAX_BROADCAST_RECENT_MUTATIONS = 8;
  readonly boardsDir: string;
  /** Last queued write per board. Each write starts once the previous one has settled. */
  private readonly writeQueues = new Map<string, Promise<unknown>>();
  private readonly appliedMutations = new Map<
    string,
    Map<string, { previousBoard: BoardDocument; board: BoardDocument }>
  >();

  constructor(dataDir?: string) {
    this.boardsDir = path.join(resolveDataDir(dataDir), 'boards');
  }

  /** Most recently updated first. Skips unreadable files so one bad board does not hide the others. */
  async list(project?: string): Promise<BoardSummary[]> {
    const ids = (await this.fileNames())
      .filter((name) => name.endsWith(BOARD_FILE_SUFFIX))
      .map((name) => name.slice(0, -BOARD_FILE_SUFFIX.length))
      .filter((id) => BoardIdSchema.safeParse(id).success);
    const boards = await Promise.all(
      ids.map((id) =>
        this.get(id).catch((error: unknown) => {
          console.error(error);
          return null;
        }),
      ),
    );
    return boards
      .filter((board) => board !== null)
      .filter((board) => project === undefined || board.project === project)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toBoardSummary);
  }

  async get(id: string): Promise<BoardDocument | null> {
    const file = this.boardFile(id);
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    let board: BoardDocument;
    try {
      board = BoardDocumentSchema.parse(JSON.parse(content));
    } catch (cause) {
      throw new Error(`board file ${file} is not a valid board`, { cause });
    }
    // A case-insensitive file system also opens `board_ABC` for `board_abc`.
    return board.id === id ? board : null;
  }

  async create(input: CreateBoardInput): Promise<BoardDocument> {
    const board = createBoardDocument(input);
    await this.enqueue(board.id, () => this.write(board));
    return board;
  }

  getRecentAppliedMutations(id: string, excludeMutationId?: string): AppliedMutationSnapshot[] {
    const perBoard = this.appliedMutations.get(id);
    if (!perBoard || perBoard.size === 0) return [];
    const entries: AppliedMutationSnapshot[] = [];
    for (const [mutationId, record] of perBoard) {
      if (mutationId === excludeMutationId) continue;
      entries.push({ mutationId, ...record });
    }
    return entries.slice(-BoardStore.MAX_BROADCAST_RECENT_MUTATIONS);
  }

  getWithAppliedMutation(
    id: string,
    pendingMutationId: string,
  ): Promise<{
    board: BoardDocument;
    appliedMutation?: {
      mutationId: string;
      previousBoard: BoardDocument;
      board: BoardDocument;
    };
  } | null> {
    return this.enqueue(id, async () => {
      const board = await this.get(id);
      if (!board) return null;
      const match = this.appliedMutations.get(id)?.get(pendingMutationId);
      return match
        ? { board, appliedMutation: { mutationId: pendingMutationId, ...match } }
        : { board };
    });
  }

  updateMetaWithPrevious(
    id: string,
    patch: UpdateBoardMetaInput,
    mutationId?: string,
  ): Promise<{ board: BoardDocument; previousBoard: BoardDocument } | null> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (!current) return null;
      const board = applyBoardMetaPatch(current, patch);
      await this.write(board);
      this.recordAppliedMutation(id, mutationId, current, board);
      return { board, previousBoard: current };
    });
  }

  async updateMeta(id: string, patch: UpdateBoardMetaInput): Promise<BoardDocument | null> {
    return (await this.updateMetaWithPrevious(id, patch))?.board ?? null;
  }

  applyOperationsWithPrevious(
    id: string,
    operations: BoardOperation[],
    mutationId?: string,
  ): Promise<(ApplyOperationsResult & { previousBoard: BoardDocument }) | null> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (!current) return null;
      const result = applyOperations(current, operations);
      await this.write(result.board);
      this.recordAppliedMutation(id, mutationId, current, result.board);
      return { ...result, previousBoard: current };
    });
  }

  async applyOperations(
    id: string,
    operations: BoardOperation[],
  ): Promise<ApplyOperationsResult | null> {
    const res = await this.applyOperationsWithPrevious(id, operations);
    if (!res) return null;
    const { previousBoard: _prev, ...rest } = res;
    return rest;
  }

  delete(id: string): Promise<boolean> {
    return this.enqueue(id, async () => {
      const file = this.boardFile(id);
      // Matches the exact name, so a board whose content is corrupt can still be deleted.
      if (!(await this.fileNames()).includes(path.basename(file))) return false;
      await rm(file);
      this.appliedMutations.delete(id);
      return true;
    });
  }

  private recordAppliedMutation(
    boardId: string,
    mutationId: string | undefined,
    previousBoard: BoardDocument,
    board: BoardDocument,
  ): void {
    if (!mutationId) return;
    let perBoard = this.appliedMutations.get(boardId);
    if (!perBoard) {
      perBoard = new Map();
      this.appliedMutations.set(boardId, perBoard);
    }
    perBoard.delete(mutationId);
    perBoard.set(mutationId, { previousBoard, board });
    while (perBoard.size > BoardStore.MAX_APPLIED_MUTATIONS_PER_BOARD) {
      const oldest = perBoard.keys().next().value;
      if (oldest === undefined) break;
      perBoard.delete(oldest);
    }
  }

  private boardFile(id: string): string {
    return path.join(this.boardsDir, `${BoardIdSchema.parse(id)}${BOARD_FILE_SUFFIX}`);
  }

  private async fileNames(): Promise<string[]> {
    try {
      return await readdir(this.boardsDir);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  private async write(board: BoardDocument): Promise<void> {
    const file = this.boardFile(board.id);
    // Never replace a good file with one that `get` would refuse to load.
    const content = JSON.stringify(BoardDocumentSchema.parse(board), null, 2);
    const tempFile = path.join(this.boardsDir, `.${board.id}.${nanoid(8)}.tmp`);
    await mkdir(this.boardsDir, { recursive: true });
    try {
      await writeFile(tempFile, content, { flush: true });
      await rename(tempFile, file);
    } catch (error) {
      await rm(tempFile, { force: true });
      throw error;
    }
  }

  private enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.writeQueues.get(id) ?? Promise.resolve();
    const result = previous.then(task);
    const settled = result
      .catch(() => undefined)
      .then(() => {
        if (this.writeQueues.get(id) === settled) this.writeQueues.delete(id);
      });
    this.writeQueues.set(id, settled);
    return result;
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
