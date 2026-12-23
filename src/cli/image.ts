import { readFile, stat } from 'node:fs/promises';
import {
  ApplyOperationsResponseSchema,
  getElement,
  MAX_ASSET_BYTES,
  type UploadAssetResponse,
  type UpsertElementInput,
} from '../shared/index';
import type { ApiClient } from './client';
import { CliError, UsageError } from './errors';

type OptionValues = Record<string, string | boolean | undefined>;

export interface ImageCommandInput {
  bytes: Buffer;
  id?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  sectionId?: string;
  alt?: string;
}

export const IMAGE_COMMAND_OPTIONS = {
  id: { type: 'string' },
  x: { type: 'string' },
  y: { type: 'string' },
  width: { type: 'string' },
  height: { type: 'string' },
  section: { type: 'string' },
  alt: { type: 'string' },
  summary: { type: 'boolean' },
} as const;

function assertImageSize(filePath: string, size: number): void {
  if (size === 0) throw new CliError(`image file "${filePath}" is empty`);
  if (size > MAX_ASSET_BYTES) {
    throw new CliError(`image file "${filePath}" exceeds ${MAX_ASSET_BYTES} bytes`);
  }
}

async function readImageFile(filePath: string): Promise<Buffer> {
  let info;
  try {
    info = await stat(filePath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliError(`cannot read image file "${filePath}": ${reason}`);
  }
  if (!info.isFile()) throw new CliError(`"${filePath}" is not a regular file`);
  assertImageSize(filePath, info.size);
  const bytes = await readFile(filePath);
  assertImageSize(filePath, bytes.length);
  return bytes;
}

function parseOptionalNumber(
  raw: string | boolean | undefined,
  flag: string,
  positive = false,
): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new UsageError(`${flag} must be a ${positive ? 'positive ' : ''}number`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || (positive && value <= 0)) {
    throw new UsageError(`${flag} must be a ${positive ? 'positive ' : ''}number`);
  }
  return value;
}

function parseOptionalNonEmptyString(
  raw: string | boolean | undefined,
  flag: string,
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new UsageError(`${flag} needs a non-empty value`);
  }
  return raw;
}

function buildImageUpsertElement(
  asset: UploadAssetResponse,
  input: ImageCommandInput,
): UpsertElementInput {
  return {
    type: 'image',
    assetId: asset.assetId,
    naturalWidth: asset.width,
    naturalHeight: asset.height,
    ...(input.id !== undefined ? { id: input.id } : {}),
    ...(input.x !== undefined ? { x: input.x } : {}),
    ...(input.y !== undefined ? { y: input.y } : {}),
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
    ...(input.alt !== undefined ? { alt: input.alt } : {}),
  };
}

export async function prepareUpload(_values: OptionValues, filePath?: string): Promise<Buffer> {
  if (!filePath) throw new UsageError('"wb upload" needs a file path');
  return readImageFile(filePath);
}

export async function prepareImage(
  values: OptionValues,
  filePath?: string,
): Promise<ImageCommandInput> {
  if (!filePath) throw new UsageError('"wb image" needs a file path');
  const id = parseOptionalNonEmptyString(values.id, '--id');
  const sectionId = parseOptionalNonEmptyString(values.section, '--section');
  const x = parseOptionalNumber(values.x, '--x');
  const y = parseOptionalNumber(values.y, '--y');
  const width = parseOptionalNumber(values.width, '--width', true);
  const height = parseOptionalNumber(values.height, '--height', true);
  const alt = typeof values.alt === 'string' ? values.alt : undefined;
  const bytes = await readImageFile(filePath);
  return { bytes, id, x, y, width, height, sectionId, alt };
}

export const uploadCommand = {
  options: {},
  takesFilePath: true,
  prepare: prepareUpload,
  async run({ client }: { client: ApiClient }, input: unknown) {
    console.log(JSON.stringify(await client.uploadAsset(input as Buffer), null, 2));
  },
};

export const imageCommand = {
  options: IMAGE_COMMAND_OPTIONS,
  takesBoardId: () => true,
  takesFilePath: true,
  prepare: prepareImage,
  async run(
    { client, boardId, values }: { client: ApiClient; boardId: string; values: OptionValues },
    rawInput: unknown,
  ) {
    const input = rawInput as ImageCommandInput;
    const asset = await client.uploadAsset(input.bytes);
    const element = buildImageUpsertElement(asset, input);
    const { board, createdIds, deletedIds } = await client.request(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/operations`,
      ApplyOperationsResponseSchema,
      { operations: [{ op: 'upsert', element }] },
    );
    if (values.summary) {
      const placedId = input.id ?? createdIds[0];
      const placed = placedId ? getElement(board.elements, placedId) : undefined;
      console.log(
        JSON.stringify({
          createdIds,
          deletedIds,
          assetId: asset.assetId,
          width: placed?.type === 'image' ? placed.width : asset.width,
          height: placed?.type === 'image' ? placed.height : asset.height,
        }),
      );
      return;
    }
    console.log(JSON.stringify({ board, createdIds, deletedIds, asset }, null, 2));
  },
};
