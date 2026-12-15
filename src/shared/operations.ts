import { nanoid } from 'nanoid';
import {
  findNonOverlappingPosition,
  getDescendantIds,
  growAncestorSections,
  isBox,
  layoutFlow,
  layoutGrid,
} from './layout';
import {
  BoardElementSchema,
  BoardOperationError,
  ConnectorElementSchema,
  findReferenceProblem,
  getElement,
  SectionElementSchema,
  ShapeElementSchema,
  StickyElementSchema,
  TextElementSchema,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type BoardSummary,
  type BoxElement,
  type ColorToken,
  type CreateBoardInput,
  type ElementPatch,
  type ElementType,
  type UpsertElementInput,
} from './schema';
import { estimateElementSize, type Size } from './sizing';

export interface ApplyOperationsResult {
  board: BoardDocument;
  /** Ids present now but not before the batch, in creation order. */
  createdIds: string[];
  /** Ids present before the batch but not now, including cascaded connectors. */
  deletedIds: string[];
}

type BoxInput = Exclude<UpsertElementInput, { type: 'connector' }>;
type ConnectorInput = Extract<UpsertElementInput, { type: 'connector' }>;

const DEFAULT_COLORS: Record<ElementType, ColorToken> = {
  sticky: 'yellow',
  shape: 'blue',
  text: 'gray',
  section: 'white',
  connector: 'gray',
};

const FIELDS_BY_TYPE: Record<ElementType, object> = {
  sticky: StickyElementSchema.shape,
  shape: ShapeElementSchema.shape,
  text: TextElementSchema.shape,
  section: SectionElementSchema.shape,
  connector: ConnectorElementSchema.shape,
};

/** Sections count up from here and everything else from zero, so sections stay behind by default. */
const SECTION_BASE_Z_INDEX = -1_000_000;

export function createBoardDocument(
  input: CreateBoardInput,
  now: string = new Date().toISOString(),
  id: string = `board_${nanoid(10)}`,
): BoardDocument {
  return { version: 1, id, title: input.title, project: input.project, createdAt: now, updatedAt: now, elements: {} };
}

export function toBoardSummary(board: BoardDocument): BoardSummary {
  const { id, title, project, createdAt, updatedAt, elements } = board;
  return { id, title, project, createdAt, updatedAt, elementCount: Object.keys(elements).length };
}

/**
 * Applies a batch in order and returns a new document. Throws
 * `BoardOperationError` on the first operation the board cannot accept, so a
 * batch either applies completely or not at all.
 */
export function applyOperations(
  doc: BoardDocument,
  operations: BoardOperation[],
  now: string = new Date().toISOString(),
): ApplyOperationsResult {
  const deletedInBatch = new Set<string>();
  let elements = doc.elements;

  operations.forEach((operation, index) => {
    try {
      switch (operation.op) {
        case 'upsert':
          elements = upsertElement(elements, operation.element);
          break;
        case 'update':
          elements = updateElement(elements, requireElement(elements, operation.id), operation.patch);
          break;
        case 'delete':
          // A batch may list a connector that an earlier delete already removed.
          if (deletedInBatch.has(operation.id) && !getElement(elements, operation.id)) break;
          elements = deleteElement(elements, requireElement(elements, operation.id), deletedInBatch);
          break;
        case 'layout':
          elements =
            operation.mode === 'flow'
              ? layoutFlow({ ...doc, elements }, { ...operation, direction: operation.direction ?? 'LR' }).elements
              : layoutGrid({ ...doc, elements }, operation).elements;
          break;
      }
    } catch (error) {
      if (!(error instanceof BoardOperationError)) throw error;
      throw new BoardOperationError(error.code, `operations[${index}] (${operation.op}): ${error.message}`, index);
    }
  });

  return {
    board: { ...doc, elements, updatedAt: now },
    createdIds: Object.keys(elements).filter((id) => !getElement(doc.elements, id)),
    deletedIds: Object.keys(doc.elements).filter((id) => !getElement(elements, id)),
  };
}

function requireElement(elements: BoardElements, id: string): BoardElement {
  const element = getElement(elements, id);
  if (!element) throw new BoardOperationError('NOT_FOUND', `element "${id}" does not exist`);
  return element;
}

function assertReferences(elements: BoardElements, element: BoardElement): void {
  const problem = findReferenceProblem(elements, element);
  if (problem) throw new BoardOperationError(problem.code, problem.message);
}

function upsertElement(elements: BoardElements, input: UpsertElementInput): BoardElements {
  const existing = input.id === undefined ? undefined : getElement(elements, input.id);
  if (existing) {
    if (existing.type !== input.type) {
      throw new BoardOperationError('INVALID', `"${existing.id}" is a ${existing.type}, not a ${input.type}`);
    }
    const { id: _id, type: _type, ...patch } = input;
    return updateElement(elements, existing, patch);
  }

  const id = input.id ?? `${input.type}_${nanoid(10)}`;
  if (input.type === 'connector') {
    const connector = createConnector(elements, id, input);
    assertReferences(elements, connector);
    return { ...elements, [id]: connector };
  }

  const box = createBox(elements, id, input);
  assertReferences(elements, box);
  const result = { ...elements, [id]: box };
  const wasPlaced = input.x === undefined || input.y === undefined;
  return wasPlaced ? growAncestorSections(result, id) : result;
}

function createConnector(elements: BoardElements, id: string, input: ConnectorInput): BoardElement {
  return {
    id,
    type: 'connector',
    fromId: input.fromId,
    toId: input.toId,
    label: input.label,
    startHead: input.startHead ?? 'none',
    endHead: input.endHead ?? 'arrow',
    color: input.color ?? DEFAULT_COLORS.connector,
    sectionId: input.sectionId ?? null,
    zIndex: input.zIndex ?? nextZIndex(elements, 'connector'),
  };
}

function createBox(elements: BoardElements, id: string, input: BoxInput): BoxElement {
  const size = inputSize(input);
  const placed =
    input.x === undefined || input.y === undefined
      ? findNonOverlappingPosition({ elements }, size.width, size.height, input.sectionId)
      : { x: input.x, y: input.y };
  const common = {
    id,
    x: input.x ?? placed.x,
    y: input.y ?? placed.y,
    ...size,
    color: input.color ?? DEFAULT_COLORS[input.type],
    sectionId: input.sectionId ?? null,
    zIndex: input.zIndex ?? nextZIndex(elements, input.type),
  };
  switch (input.type) {
    case 'sticky':
      return { ...common, type: 'sticky', text: input.text };
    case 'shape':
      return { ...common, type: 'shape', shape: input.shape ?? 'rectangle', text: input.text ?? '' };
    case 'text':
      return { ...common, type: 'text', text: input.text, fontSize: input.fontSize ?? 'md' };
    case 'section':
      return { ...common, type: 'section', title: input.title };
  }
}

function inputSize(input: BoxInput): Size {
  const estimated = estimateElementSize(input.type, input.type === 'section' ? input.title : (input.text ?? ''), {
    width: input.width,
    shape: input.type === 'shape' ? input.shape : undefined,
    fontSize: input.type === 'text' ? input.fontSize : undefined,
  });
  return { width: estimated.width, height: input.height ?? estimated.height };
}

function nextZIndex(elements: BoardElements, type: ElementType): number {
  const isSection = type === 'section';
  const base = isSection ? SECTION_BASE_Z_INDEX : 0;
  return Object.values(elements)
    .filter((element) => (isSection ? element.zIndex < 0 : element.zIndex >= 0))
    .reduce((max, { zIndex }) => Math.max(max, zIndex), base) + 1;
}

function updateElement(elements: BoardElements, current: BoardElement, patch: ElementPatch): BoardElements {
  const changes = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
  const unknownField = Object.keys(changes).find((field) => !Object.hasOwn(FIELDS_BY_TYPE[current.type], field));
  if (unknownField) {
    throw new BoardOperationError('INVALID', `"${unknownField}" is not a field of ${current.type} "${current.id}"`);
  }

  const updated = BoardElementSchema.parse({ ...current, ...changes });
  assertReferences(elements, updated);
  const fitted = fitToText(current, updated, patch);
  let result: BoardElements = { ...elements, [current.id]: fitted };

  if (fitted !== updated) result = growAncestorSections(result, current.id);
  if (patch.zIndex === undefined) result = raiseAboveParentSection(result, fitted);
  return result;
}

/** Enlarges a box whose new text no longer fits, unless the patch sets the size itself. Never shrinks it. */
function fitToText(current: BoardElement, updated: BoardElement, patch: ElementPatch): BoardElement {
  if (!isBox(updated) || updated.type === 'section' || current.type !== updated.type) return updated;
  const metricsChanged =
    ('text' in current && current.text !== updated.text) ||
    (current.type === 'shape' && updated.type === 'shape' && current.shape !== updated.shape) ||
    (current.type === 'text' && updated.type === 'text' && current.fontSize !== updated.fontSize);
  if (!metricsChanged) return updated;

  const options = {
    shape: updated.type === 'shape' ? updated.shape : undefined,
    fontSize: updated.type === 'text' ? updated.fontSize : undefined,
  };
  // Plain text has no visible box, so it widens before wrapping. Other boxes keep the width the user sees.
  const width =
    updated.type === 'text' && patch.width === undefined
      ? Math.max(updated.width, estimateElementSize(updated.type, updated.text, options).width)
      : updated.width;
  const height =
    patch.height === undefined
      ? Math.max(updated.height, estimateElementSize(updated.type, updated.text, { ...options, width }).height)
      : updated.height;
  return width === updated.width && height === updated.height ? updated : { ...updated, width, height };
}

/** A section moved into a newer section would otherwise be hidden behind it. */
function raiseAboveParentSection(elements: BoardElements, element: BoardElement): BoardElements {
  if (element.type !== 'section' || !element.sectionId) return elements;
  const parent = getElement(elements, element.sectionId);
  if (!parent || element.zIndex > parent.zIndex) return elements;

  let result = elements;
  for (const id of [element.id, ...getDescendantIds(elements, element.id)]) {
    const section = getElement(result, id);
    if (section?.type === 'section') {
      result = { ...result, [id]: { ...section, zIndex: nextZIndex(result, 'section') } };
    }
  }
  return result;
}

/** Deleting a section keeps its children and hands them to the section around it. */
function deleteElement(elements: BoardElements, target: BoardElement, deletedIds: Set<string>): BoardElements {
  const result: BoardElements = {};
  for (const [id, element] of Object.entries(elements)) {
    const isAttached = element.type === 'connector' && (element.fromId === target.id || element.toId === target.id);
    if (id === target.id || isAttached) {
      deletedIds.add(id);
    } else {
      result[id] = element.sectionId === target.id ? { ...element, sectionId: target.sectionId ?? null } : element;
    }
  }
  return result;
}
