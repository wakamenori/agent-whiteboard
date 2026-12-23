import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  BoardStateResponseSchema,
  elementPlainText,
  getAncestorSectionIds,
  getDescendantIds,
  getElement,
  plainText,
  type BoardDocument,
  type BoardElement,
  type BoardStateResponse,
  type BoardSummary,
} from '../shared/index';
import { parseElementTarget, resolveElementTarget, type ElementTarget } from './elementTarget';
import { CliError, UsageError } from './errors';

type Target = ElementTarget | { kind: 'section'; id: string };
export type ReadOptions =
  | { view: 'outline' }
  | { view: 'diff'; baseline: BoardDocument }
  | { view: 'search'; keyword: string; target?: Target }
  | { view: 'full' | 'summary' | 'text'; target?: Target };

type Flags = Record<string, string | boolean | undefined>;

function parseTarget(values: Flags): Target | undefined {
  const target = parseElementTarget(values);
  if (typeof values.section !== 'string') return target;
  if (!values.section.trim() || target)
    throw new UsageError('--section needs one ID and cannot be combined with --ids or --selected');
  return { kind: 'section', id: values.section };
}

async function readSnapshot(path: string) {
  if (!path) throw new UsageError('--diff needs a snapshot path');
  const source = await readFile(path, 'utf8');
  try {
    return BoardStateResponseSchema.parse(JSON.parse(source)).board;
  } catch {
    throw new UsageError('--diff requires the full JSON output of an unfiltered wb get');
  }
}

export async function parseReadOptions(values: Flags): Promise<ReadOptions> {
  const target = parseTarget(values);
  if (typeof values.keyword === 'string')
    return { view: 'search', keyword: normalize(values.keyword), target };
  const modes = [values.summary, values['text-only'], values.outline, values.diff];
  if (modes.filter((v) => v !== undefined).length > 1)
    throw new UsageError('choose one of --summary, --text-only, --outline or --diff');
  if ((values.outline || values.diff !== undefined) && target)
    throw new UsageError('--outline and --diff require an unfiltered board');
  if (values.outline) return { view: 'outline' };
  if (typeof values.diff === 'string')
    return { view: 'diff', baseline: await readSnapshot(values.diff) };
  return { view: values.summary ? 'summary' : values['text-only'] ? 'text' : 'full', target };
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

function summarizeElement(element: BoardElement) {
  const { type, sectionId } = element;
  const base = { type, sectionId: sectionId ?? undefined };
  if (element.type === 'connector') {
    const { start, end, label } = element;
    return { ...base, start, end, label };
  }
  const { x, y, width, height } = element;
  const box = { ...base, x, y, width, height };
  switch (element.type) {
    case 'section':
      return { ...box, title: element.title };
    case 'image':
      return {
        ...box,
        assetId: element.assetId,
        naturalWidth: element.naturalWidth,
        naturalHeight: element.naturalHeight,
        ...(element.alt ? { alt: element.alt } : {}),
      };
    case 'sticky':
    case 'shape':
    case 'text':
      return { ...box, text: plainText(element.text) };
  }
}

function outline({ id, title, revision, elements }: BoardDocument) {
  const items = Object.values(elements);
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const parent of getAncestorSectionIds(elements, item.id)) {
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
  }
  const sections = Object.fromEntries(
    items
      .filter((item) => item.type === 'section')
      .map((item) => [
        item.id,
        {
          title: item.title,
          sectionId: item.sectionId ?? undefined,
          count: counts.get(item.id) ?? 0,
        },
      ]),
  );
  const outside = items.filter((item) => item.type !== 'section' && !item.sectionId).length;
  return { id, title, revision, count: items.length, outside, sections };
}

function metadata({ title, project, labels, properties, createdAt }: BoardDocument) {
  return { title, project, labels, properties, createdAt };
}

function diff({ board, selectedIds }: BoardStateResponse, baseline: BoardDocument) {
  if (baseline.id !== board.id) throw new CliError('snapshot belongs to a different board');
  const added = new Map<string, BoardElement>();
  const updated = new Map<string, BoardElement>();
  for (const [id, element] of Object.entries(board.elements)) {
    const previous = getElement(baseline.elements, id);
    if (!previous) added.set(id, element);
    else if (!isDeepStrictEqual(previous, element)) updated.set(id, element);
  }
  const deletedIds = Object.keys(baseline.elements).filter((id) => !getElement(board.elements, id));
  const current = metadata(board);
  return {
    boardId: board.id,
    revision: board.revision,
    selectedIds,
    added: Object.fromEntries(added),
    updated: Object.fromEntries(updated),
    deletedIds,
    metadata: isDeepStrictEqual(current, metadata(baseline)) ? undefined : current,
  };
}

function resolveItems({ board: { elements }, selectedIds }: BoardStateResponse, target?: Target) {
  if (!target) return Object.values(elements);
  if (target.kind !== 'section') return resolveElementTarget(elements, selectedIds, target);
  const section = getElement(elements, target.id);
  if (section?.type !== 'section')
    throw new CliError(`section "${target.id}" was not found on this board`);
  return resolveElementTarget(elements, selectedIds, {
    kind: 'ids',
    ids: [target.id, ...getDescendantIds(elements, target.id)],
  });
}

export function projectBoardState(state: BoardStateResponse, options: ReadOptions) {
  const { board, selectedIds } = state;
  if (options.view === 'outline') return outline(board);
  if (options.view === 'diff') return diff(state, options.baseline);
  if (options.view === 'full' && !options.target) return state;
  const items = resolveItems(state, options.target);
  const entries = new Map<string, unknown>();
  for (const item of items) {
    if (options.view === 'search') {
      const text = elementPlainText(item);
      if (normalize(text).includes(options.keyword))
        entries.set(item.id, { type: item.type, sectionId: item.sectionId ?? undefined, text });
    } else if (options.view === 'text') entries.set(item.id, elementPlainText(item));
    else entries.set(item.id, options.view === 'summary' ? summarizeElement(item) : item);
  }
  const elements = Object.fromEntries(entries);
  const { id, title, revision, properties, labels } = board;
  return {
    board:
      options.view === 'full'
        ? { id, title, revision, properties, labels, elements }
        : { id, title, revision, elements },
    selectedIds: selectedIds.filter((key) => entries.has(key)),
  };
}

export function summarizeProjects(boards: BoardSummary[]) {
  const byProject = new Map<
    string,
    { project: string; boardCount: number; latestUpdatedAt: string }
  >();
  let unassignedCount = 0;
  for (const board of boards) {
    if (!board.project) {
      unassignedCount += 1;
      continue;
    }
    const existing = byProject.get(board.project);
    if (!existing) {
      byProject.set(board.project, {
        project: board.project,
        boardCount: 1,
        latestUpdatedAt: board.updatedAt,
      });
    } else {
      existing.boardCount += 1;
      if (board.updatedAt > existing.latestUpdatedAt) existing.latestUpdatedAt = board.updatedAt;
    }
  }
  const projects = [...byProject.values()].sort((a, b) =>
    b.latestUpdatedAt.localeCompare(a.latestUpdatedAt),
  );
  return { projects, unassignedCount };
}
