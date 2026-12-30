import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  ApplyOperationsResponseSchema,
  BoardOperationError,
  BoardStateResponseSchema,
  findBoardDiagnostics,
  getDescendantIds,
  getElement,
  isBox,
  type BoardDocument,
  type BoardWarning,
  type Rect,
} from '../shared/index';
import type { ApiClient } from './client';
import { CliError, UsageError } from './errors';

const fields = z.record(z.string(), z.unknown());
const boxTypes = new Set(['sticky', 'shape', 'text', 'section']);
const box = [z.enum(['sticky', 'shape', 'text', 'section']), z.string(), z.unknown()] as const;
const edge = [z.literal('connector'), z.string(), z.string(), z.string()] as const;
const shorthand = z.union([
  z.tuple(box),
  z.tuple([...box, fields]),
  z.tuple(edge),
  z.tuple([...edge, fields]),
  z.tuple([z.literal('update'), z.string(), fields]),
  z.tuple([z.literal('delete'), z.string()]),
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeCompactError(value: unknown[], index: number): string {
  const head = value[0];
  if (typeof head === 'string' && boxTypes.has(head)) {
    return `invalid --compact operation at index ${index}: expected ["${head}", id, textOrTitle, fields?]`;
  }
  if (head === 'connector') {
    return `invalid --compact operation at index ${index}: expected ["connector", id, startBoxId, endBoxId, fields?]`;
  }
  if (head === 'update') {
    return `invalid --compact operation at index ${index}: expected ["update", id, patch]`;
  }
  if (head === 'delete') {
    return `invalid --compact operation at index ${index}: expected ["delete", id]`;
  }
  return `invalid --compact operation at index ${index}: unknown shorthand "${String(head)}" (expected sticky|shape|text|section|connector|update|delete)`;
}

function mergeConnectorEndpoint(
  base: { kind: 'box'; id: string },
  extra: unknown,
  index: number,
): Record<string, unknown> {
  if (extra === undefined) return base;
  if (!isPlainRecord(extra) || Object.hasOwn(extra, 'kind') || Object.hasOwn(extra, 'id')) {
    throw new UsageError(`duplicate --compact field at index ${index}`);
  }
  return { ...base, ...extra };
}

function expandOperation(value: unknown, index: number): unknown {
  if (!Array.isArray(value)) return value;
  const parsed = shorthand.safeParse(value);
  if (!parsed.success) throw new UsageError(describeCompactError(value, index));
  const tuple = parsed.data;
  const [type, id] = tuple;
  if (tuple[0] === 'update') return { op: type, id, patch: tuple[2] };
  if (tuple[0] === 'delete') return { op: type, id };
  if (tuple[0] === 'connector') {
    const extras = tuple[4];
    if (extras && (Object.hasOwn(extras, 'type') || Object.hasOwn(extras, 'id'))) {
      throw new UsageError(`duplicate --compact field at index ${index}`);
    }
    const { start: extraStart, end: extraEnd, ...rest } = extras ?? {};
    return {
      op: 'upsert',
      element: {
        type,
        id,
        start: mergeConnectorEndpoint({ kind: 'box', id: tuple[2] }, extraStart, index),
        end: mergeConnectorEndpoint({ kind: 'box', id: tuple[3] }, extraEnd, index),
        ...rest,
      },
    };
  }
  const required = { type, id, [type === 'section' ? 'title' : 'text']: tuple[2] };
  const extras = tuple[3];
  if (extras && Object.keys(required).some((key) => Object.hasOwn(extras, key))) {
    throw new UsageError(`duplicate --compact field at index ${index}`);
  }
  return { op: 'upsert', element: { ...required, ...extras } };
}

export async function prepareOperations({
  file,
  ops,
  compact,
}: Record<string, string | boolean | undefined>) {
  const input = parseJson(
    await readOperations(
      typeof file === 'string' ? file : undefined,
      typeof ops === 'string' ? ops : undefined,
    ),
  );
  const batch: unknown = Array.isArray(input) ? { operations: input } : input;
  if (!compact) return batch;
  if (!isPlainRecord(batch) || !Array.isArray(batch.operations)) {
    throw new UsageError('--compact requires an array of operations');
  }
  return { ...batch, operations: batch.operations.map(expandOperation) };
}

async function readOperations(file?: string, ops?: string): Promise<string> {
  if (file !== undefined && ops !== undefined) {
    throw new UsageError('use either --file or --ops, not both');
  }
  if (ops !== undefined) return ops;
  if (file !== undefined) return readFile(file, 'utf8');
  if (process.stdin.isTTY) throw new UsageError('pass operations with --file, --ops or stdin');
  return text(process.stdin);
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new CliError(`operations are not valid JSON: ${(error as Error).message}`);
  }
}

function addLayoutTouchedIds(
  record: Record<string, unknown>,
  board: BoardDocument,
  add: (id: unknown) => void,
): void {
  if (Array.isArray(record.elementIds)) {
    for (const id of record.elementIds) add(id);
    if (typeof record.sectionId === 'string') add(record.sectionId);
    return;
  }
  if (typeof record.sectionId === 'string') {
    add(record.sectionId);
    for (const id of getDescendantIds(board.elements, record.sectionId)) add(id);
    return;
  }
  for (const el of Object.values(board.elements)) {
    if (isBox(el) && !el.sectionId) add(el.id);
  }
}

export function collectTouchedIds(
  input: unknown,
  board: BoardDocument,
  createdIds: readonly string[],
  deletedIds: readonly string[],
): Set<string> {
  const deleted = new Set(deletedIds);
  const touched = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === 'string' && !deleted.has(id)) touched.add(id);
  };
  for (const id of createdIds) add(id);
  const operations = isPlainRecord(input) ? input.operations : undefined;
  if (!Array.isArray(operations)) return touched;

  for (const op of operations) {
    if (!isPlainRecord(op)) continue;
    if (op.op === 'upsert' && isPlainRecord(op.element)) add(op.element.id);
    else if (op.op === 'update') add(op.id);
    else if (op.op === 'layout') addLayoutTouchedIds(op, board, add);
  }
  return touched;
}

export interface ApplyCommandResult {
  board: BoardDocument;
  createdIds: string[];
  deletedIds: string[];
  warnings: BoardWarning[];
  bounds?: Record<string, Rect>;
}

function collectTouchedBounds(
  board: BoardDocument,
  touchedIds: Iterable<string>,
): Record<string, Rect> {
  const result: Record<string, Rect> = {};
  for (const id of touchedIds) {
    const el = getElement(board.elements, id);
    if (!el || !isBox(el)) continue;
    result[id] = { x: el.x, y: el.y, width: el.width, height: el.height };
  }
  return result;
}

export function formatApplyOutput(
  result: ApplyCommandResult,
  options: { summary: boolean; dryRun: boolean },
): Record<string, unknown> {
  const prefix = options.dryRun ? { dryRun: true } : {};
  const { board, createdIds, deletedIds, warnings, bounds } = result;
  if (options.summary) {
    return {
      ...prefix,
      createdIds,
      deletedIds,
      warnings,
      ...(options.dryRun && bounds ? { bounds } : {}),
    };
  }
  return {
    ...prefix,
    board,
    createdIds,
    deletedIds,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function parseOptionalNumber(raw: string | boolean | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = typeof raw === 'string' && raw !== '' ? Number(raw) : Number.NaN;
  if (Number.isNaN(value)) throw new UsageError(`${flag} must be a number`);
  return value;
}

function parseOptionalPositiveInt(
  raw: string | boolean | undefined,
  flag: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const value = typeof raw === 'string' && raw !== '' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 1) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return value;
}

export function prepareLayoutOptions({
  mode,
  direction,
  section,
  gap,
  columns,
}: Record<string, string | boolean | undefined>) {
  if (mode === undefined) throw new UsageError('--mode is required');
  return {
    operations: [
      {
        op: 'layout',
        mode,
        direction,
        sectionId: section,
        gap: parseOptionalNumber(gap, '--gap'),
        columns: parseOptionalPositiveInt(columns, '--columns'),
      },
    ],
  };
}

export function runDryRunApply(current: BoardDocument, input: unknown): ApplyCommandResult {
  const parsed = ApplyOperationsInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new CliError(z.prettifyError(parsed.error), {
      status: 400,
      issues: parsed.error.issues,
    });
  }
  try {
    const { board, createdIds, deletedIds } = applyOperations(current, parsed.data.operations);
    const touchedIds = collectTouchedIds(input, board, createdIds, deletedIds);
    return {
      board,
      createdIds,
      deletedIds,
      warnings: findBoardDiagnostics(board, touchedIds),
      bounds: collectTouchedBounds(board, touchedIds),
    };
  } catch (error) {
    if (error instanceof BoardOperationError) {
      throw new CliError(error.message, {
        status: error.code === 'NOT_FOUND' ? 404 : 400,
        code: error.code,
        operationIndex: error.operationIndex,
      });
    }
    throw error;
  }
}

export async function executeApplyCommand(
  client: ApiClient,
  boardUrlPath: string,
  input: unknown,
  options: { summary: boolean; dryRun: boolean },
): Promise<Record<string, unknown>> {
  if (options.dryRun) {
    const { board: current } = await client.request('GET', boardUrlPath, BoardStateResponseSchema);
    return formatApplyOutput(runDryRunApply(current, input), options);
  }
  const applied = await client.request(
    'POST',
    `${boardUrlPath}/operations`,
    ApplyOperationsResponseSchema,
    input,
  );
  const warnings = findBoardDiagnostics(
    applied.board,
    collectTouchedIds(input, applied.board, applied.createdIds, applied.deletedIds),
  );
  return formatApplyOutput({ ...applied, warnings }, options);
}
