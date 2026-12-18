import { nanoid } from 'nanoid';
import {
  defineLabel,
  defineProperty,
  deleteLabel,
  deleteProperty,
  detachLabel,
  removePropertyValues,
} from './cardMetadata';
import { deleteElement, updateElement, upsertElement } from './elementOps';
import { layoutFlow, layoutGrid } from './layout';
import {
  BoardOperationError,
  type BoardOperation,
  type BoardSummary,
  type CreateBoardInput,
  type UpdateBoardMetaInput,
} from './protocol';
import {
  BOARD_SCHEMA_VERSION,
  getBoardLabels,
  getBoardProperties,
  getBoardRevision,
  getElement,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type LabelDefinition,
  type PropertyDefinition,
} from './schema';

export interface ApplyOperationsResult {
  board: BoardDocument;
  /** Ids present now but not before the batch, in creation order. */
  createdIds: string[];
  /** Ids present before the batch but not now, including cascaded connectors. */
  deletedIds: string[];
}

export function createBoardDocument(
  input: CreateBoardInput,
  now: string = new Date().toISOString(),
  id: string = `board_${nanoid(10)}`,
): BoardDocument {
  return {
    version: BOARD_SCHEMA_VERSION,
    id,
    title: input.title,
    project: input.project,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    elements: {},
  };
}

export function applyBoardMetaPatch(
  doc: BoardDocument,
  patch: UpdateBoardMetaInput,
  now: string = new Date().toISOString(),
): BoardDocument {
  const board: BoardDocument = {
    ...doc,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    updatedAt: now,
    revision: getBoardRevision(doc) + 1,
  };
  if (patch.project === null) {
    delete board.project;
  } else if (patch.project !== undefined) {
    board.project = patch.project;
  }
  return board;
}

export function toBoardSummary(board: BoardDocument): BoardSummary {
  const { id, title, project, createdAt, updatedAt, elements } = board;
  return { id, title, project, createdAt, updatedAt, elementCount: Object.keys(elements).length };
}

interface BatchState {
  elements: BoardElements;
  // These stay undefined on a board that never defined any, so its document does not change shape.
  properties: PropertyDefinition[] | undefined;
  labels: LabelDefinition[] | undefined;
  deletedInBatch: Set<string>;
}

function requireElement(elements: BoardElements, id: string): BoardElement {
  const element = getElement(elements, id);
  if (!element) throw new BoardOperationError('NOT_FOUND', `element "${id}" does not exist`);
  return element;
}

function applySingleOperation(
  doc: BoardDocument,
  state: BatchState,
  operation: BoardOperation,
): void {
  const { elements, properties, labels, deletedInBatch } = state;
  switch (operation.op) {
    case 'upsert':
      state.elements = upsertElement(elements, operation.element, { properties, labels });
      return;
    case 'update':
      state.elements = updateElement(
        elements,
        requireElement(elements, operation.id),
        operation.patch,
        { properties, labels },
      );
      return;
    case 'delete':
      // A batch may list a connector that an earlier delete already removed.
      if (deletedInBatch.has(operation.id) && !getElement(elements, operation.id)) return;
      state.elements = deleteElement(
        elements,
        requireElement(elements, operation.id),
        deletedInBatch,
      );
      return;
    case 'layout':
      state.elements =
        operation.mode === 'flow'
          ? layoutFlow(
              { ...doc, elements },
              { ...operation, direction: operation.direction ?? 'LR' },
            ).elements
          : layoutGrid({ ...doc, elements }, operation).elements;
      return;
    case 'defineProperty':
      state.properties = defineProperty(getBoardProperties({ properties }), operation.property);
      return;
    case 'deleteProperty':
      state.properties = deleteProperty(getBoardProperties({ properties }), operation.id);
      state.elements = removePropertyValues(elements, operation.id);
      return;
    case 'defineLabel':
      state.labels = defineLabel(getBoardLabels({ labels }), operation.label);
      return;
    case 'deleteLabel':
      state.labels = deleteLabel(getBoardLabels({ labels }), operation.id);
      state.elements = detachLabel(elements, operation.id);
      return;
  }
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
  const state: BatchState = {
    elements: doc.elements,
    properties: doc.properties ? [...doc.properties] : undefined,
    labels: doc.labels ? [...doc.labels] : undefined,
    deletedInBatch: new Set<string>(),
  };

  operations.forEach((operation, index) => {
    try {
      applySingleOperation(doc, state, operation);
    } catch (error) {
      if (!(error instanceof BoardOperationError)) throw error;
      throw new BoardOperationError(
        error.code,
        `operations[${index}] (${operation.op}): ${error.message}`,
        index,
      );
    }
  });

  const { elements, properties, labels } = state;
  return {
    board: {
      ...doc,
      ...(properties && { properties }),
      ...(labels && { labels }),
      elements,
      updatedAt: now,
      revision: getBoardRevision(doc) + 1,
    },
    createdIds: Object.keys(elements).filter((id) => !getElement(doc.elements, id)),
    deletedIds: Object.keys(doc.elements).filter((id) => !getElement(elements, id)),
  };
}
