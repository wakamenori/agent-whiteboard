import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { CliError, UsageError } from './errors';

const fields = z.record(z.string(), z.unknown());
const box = [z.enum(['sticky', 'shape', 'text', 'section']), z.string(), z.string()] as const;
const edge = [z.literal('connector'), z.string(), z.string(), z.string()] as const;
const shorthand = z.union([
  z.tuple(box),
  z.tuple([...box, fields]),
  z.tuple(edge),
  z.tuple([...edge, fields]),
  z.tuple([z.literal('update'), z.string(), fields]),
  z.tuple([z.literal('delete'), z.string()]),
]);

function expandOperation(value: unknown, index: number): unknown {
  if (!Array.isArray(value)) return value;
  const parsed = shorthand.safeParse(value);
  if (!parsed.success) throw new UsageError(`invalid --compact operation at index ${index}`);
  const tuple = parsed.data;
  const [type, id] = tuple;
  if (tuple[0] === 'update') return { op: type, id, patch: tuple[2] };
  if (tuple[0] === 'delete') return { op: type, id };
  const [required, extras] =
    tuple[0] === 'connector'
      ? [
          { type, id, start: { kind: 'box', id: tuple[2] }, end: { kind: 'box', id: tuple[3] } },
          tuple[4],
        ]
      : [{ type, id, [type === 'section' ? 'title' : 'text']: tuple[2] }, tuple[3]];
  if (extras && Object.keys(required).some((key) => Object.hasOwn(extras, key)))
    throw new UsageError(`duplicate --compact field at index ${index}`);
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
  if (
    !batch ||
    typeof batch !== 'object' ||
    !('operations' in batch) ||
    !Array.isArray(batch.operations)
  )
    throw new UsageError('--compact requires an array of operations');
  return { ...batch, operations: batch.operations.map(expandOperation) };
}

async function readOperations(file?: string, ops?: string): Promise<string> {
  if (file !== undefined && ops !== undefined)
    throw new UsageError('use either --file or --ops, not both');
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

export function collectTouchedIds(
  input: unknown,
  createdIds: readonly string[],
  deletedIds: readonly string[],
): Set<string> {
  const deleted = new Set(deletedIds);
  const touched = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === 'string' && !deleted.has(id)) touched.add(id);
  };
  for (const id of createdIds) add(id);
  const operations =
    typeof input === 'object' && input !== null && 'operations' in input
      ? (input as { operations?: unknown }).operations
      : undefined;
  if (Array.isArray(operations)) {
    for (const op of operations) {
      if (typeof op !== 'object' || op === null || !('op' in op)) continue;
      const record = op as { op?: unknown; id?: unknown; element?: { id?: unknown } };
      if (record.op === 'upsert') add(record.element?.id);
      else if (record.op === 'update') add(record.id);
    }
  }
  return touched;
}
