import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import {
  applyBoardMetaPatch,
  applyOperations,
  AssetIdSchema,
  assetMimeType,
  assetUrl,
  BoardDocumentSchema,
  BoardIdSchema,
  createBoardDocument,
  inspectImageBytes,
  MAX_ASSET_BYTES,
  toBoardSummary,
  type ApplyOperationsResult,
  type BoardDocument,
  type BoardOperation,
  type BoardSummary,
  type CreateBoardInput,
  type ImageMimeType,
  type UpdateBoardMetaInput,
  type UploadAssetResponse,
} from '../shared/index';
import { DEFAULT_DATA_DIR_NAME } from './defaults';

const BOARD_FILE_SUFFIX = '.json';

export function resolveDataDir(dataDir?: string): string {
  return path.resolve(
    dataDir || process.env.WB_DATA_DIR || path.join(os.homedir(), DEFAULT_DATA_DIR_NAME),
  );
}

/**
 * One JSON file per board. Methods return null (or false) for a board that
 * does not exist and throw a `ZodError` for an id that could never exist.
 */
export class BoardStore {
  readonly boardsDir: string;
  /** Last queued write per board. Each write starts once the previous one has settled. */
  private readonly writeQueues = new Map<string, Promise<unknown>>();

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

  updateMetaWithPrevious(
    id: string,
    patch: UpdateBoardMetaInput,
  ): Promise<{ board: BoardDocument; previousBoard: BoardDocument } | null> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (!current) return null;
      const board = applyBoardMetaPatch(current, patch);
      await this.write(board);
      return { board, previousBoard: current };
    });
  }

  async updateMeta(id: string, patch: UpdateBoardMetaInput): Promise<BoardDocument | null> {
    return (await this.updateMetaWithPrevious(id, patch))?.board ?? null;
  }

  applyOperationsWithPrevious(
    id: string,
    operations: BoardOperation[],
  ): Promise<(ApplyOperationsResult & { previousBoard: BoardDocument }) | null> {
    return this.enqueue(id, async () => {
      const current = await this.get(id);
      if (!current) return null;
      const result = applyOperations(current, operations);
      await this.write(result.board);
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
      return true;
    });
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
    await atomicWriteFile(this.boardsDir, file, board.id, content);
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

export class InvalidImageError extends Error {
  override readonly name = 'InvalidImageError';
}

/** Content-addressed binary store for uploaded board images under `<dataDir>/assets`. */
export class AssetStore {
  readonly assetsDir: string;

  constructor(dataDir?: string) {
    this.assetsDir = path.join(resolveDataDir(dataDir), 'assets');
  }

  async save(bytes: Buffer): Promise<UploadAssetResponse> {
    if (bytes.length === 0) throw new InvalidImageError('image body is empty');
    if (bytes.length > MAX_ASSET_BYTES) {
      throw new InvalidImageError(`image exceeds ${MAX_ASSET_BYTES} bytes`);
    }
    const meta = inspectImageBytes(bytes);
    if (!meta) {
      throw new InvalidImageError(
        'unsupported or corrupt image; supported formats: PNG, JPEG, WebP, GIF',
      );
    }
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const assetId = AssetIdSchema.parse(`${hash}.${meta.ext}`);
    const target = path.join(this.assetsDir, assetId);
    if (!(await fileExists(target))) {
      await atomicWriteFile(this.assetsDir, target, assetId, bytes);
    }
    return {
      assetId,
      mimeType: meta.mimeType,
      width: meta.width,
      height: meta.height,
      sizeBytes: bytes.length,
      url: assetUrl(assetId),
    };
  }

  async read(assetId: string): Promise<{ bytes: Buffer; mimeType: ImageMimeType } | null> {
    const parsed = AssetIdSchema.safeParse(assetId);
    if (!parsed.success) return null;
    try {
      const bytes = await readFile(path.join(this.assetsDir, parsed.data));
      return { bytes, mimeType: assetMimeType(parsed.data) };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }
}

async function atomicWriteFile(
  dir: string,
  target: string,
  prefix: string,
  data: string | Buffer,
): Promise<void> {
  const tempFile = path.join(dir, `.${prefix}.${nanoid(8)}.tmp`);
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(tempFile, data, { flush: true });
    await rename(tempFile, target);
  } catch (error) {
    await rm(tempFile, { force: true });
    throw error;
  }
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
