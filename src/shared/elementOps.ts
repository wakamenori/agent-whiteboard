import { nanoid } from 'nanoid';
import { defaultConnectorRouting } from './geometry';
import { defaultImageSize } from './imageHeader';
import {
  CARD_ONLY_FIELDS,
  LABEL_EDIT_FIELDS,
  labelIdsField,
  mergeProperties,
  propertiesField,
  resolveLabelIds,
} from './cardMetadata';
import { findNonOverlappingPosition, getDescendantIds, growAncestorSections } from './layout';
import { BoardOperationError, type ElementPatch, type UpsertElementInput } from './protocol';
import { normalizeRichText, richTextEqual } from './richText';
import {
  BoardElementSchema,
  connectorBoxIds,
  ConnectorElementSchema,
  findReferenceProblem,
  getBoardLabels,
  getBoardProperties,
  getElement,
  ImageElementSchema,
  isCard,
  isRichTextElement,
  SectionElementSchema,
  ShapeElementSchema,
  StickyElementSchema,
  TextElementSchema,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ColorToken,
  type ElementType,
} from './schema';
import { estimateElementSize, resolveLabelNames, type Size } from './sizing';

type BoxInput = Exclude<UpsertElementInput, { type: 'connector' }>;
type ConnectorInput = Extract<UpsertElementInput, { type: 'connector' }>;
type ColoredElementType = 'sticky' | 'shape' | 'text' | 'section' | 'connector';
/** What the values on a card may refer to. */
export type BoardDefinitions = Pick<BoardDocument, 'properties' | 'labels'>;

const DEFAULT_COLORS: Record<ColoredElementType, ColorToken> = {
  sticky: 'yellow',
  shape: 'blue',
  text: 'gray',
  section: 'white',
  connector: 'gray',
};

/** Fields a patch may contain, by the type of its target. */
const FIELDS_BY_TYPE: Record<ElementType, object> = {
  sticky: { ...StickyElementSchema.shape, ...LABEL_EDIT_FIELDS },
  shape: { ...ShapeElementSchema.shape, ...LABEL_EDIT_FIELDS },
  text: TextElementSchema.shape,
  section: SectionElementSchema.shape,
  connector: ConnectorElementSchema.shape,
  image: ImageElementSchema.shape,
};

/** Sections count up from here and everything else from zero, so sections stay behind by default. */
const SECTION_BASE_Z_INDEX = -1_000_000;

function assertReferences(elements: BoardElements, element: BoardElement): void {
  const problem = findReferenceProblem(elements, element);
  if (problem) throw new BoardOperationError(problem.code, problem.message);
}

export function upsertElement(
  elements: BoardElements,
  input: UpsertElementInput,
  definitions: BoardDefinitions,
): BoardElements {
  const existing = input.id === undefined ? undefined : getElement(elements, input.id);
  if (existing) {
    if (existing.type !== input.type) {
      throw new BoardOperationError(
        'INVALID',
        `"${existing.id}" is a ${existing.type}, not a ${input.type}`,
      );
    }
    const { id: _id, type: _type, ...patch } = input;
    return updateElement(elements, existing, patch, definitions);
  }
  // Callers that skip the strict input schema would otherwise lose the values silently.
  if (input.type !== 'sticky' && input.type !== 'shape') {
    const cardField = Object.entries(input).find(
      ([field, value]) => CARD_ONLY_FIELDS.includes(field) && value !== undefined,
    );
    if (cardField)
      throw new BoardOperationError('INVALID', `"${cardField[0]}" is not a field of ${input.type}`);
  }

  const id = input.id ?? `${input.type}_${nanoid(10)}`;
  if (input.type === 'connector') {
    const connector = createConnector(elements, id, input);
    assertReferences(elements, connector);
    return { ...elements, [id]: connector };
  }

  const box = createBox(elements, id, input, definitions);
  assertReferences(elements, box);
  const result = { ...elements, [id]: box };
  const wasPlaced = input.x === undefined || input.y === undefined;
  return wasPlaced ? growAncestorSections(result, id) : result;
}

function createConnector(elements: BoardElements, id: string, input: ConnectorInput): BoardElement {
  return {
    id,
    type: 'connector',
    start: input.start,
    end: input.end,
    ...(input.waypoint ? { waypoint: input.waypoint } : {}),
    routing: input.routing ?? defaultConnectorRouting(input.start, input.end),
    strokeStyle: input.strokeStyle ?? 'solid',
    strokeWidth: input.strokeWidth ?? 'thin',
    label: input.label,
    startHead: input.startHead ?? 'none',
    endHead: input.endHead ?? 'arrow',
    color: input.color ?? DEFAULT_COLORS.connector,
    sectionId: input.sectionId ?? null,
    zIndex: input.zIndex ?? nextZIndex(elements, 'connector'),
  };
}

function createCardFields(
  input: Extract<BoxInput, { type: 'sticky' | 'shape' }>,
  definitions: BoardDefinitions,
) {
  return {
    ...propertiesField(
      mergeProperties(getBoardProperties(definitions), undefined, input.properties),
    ),
    ...labelIdsField(resolveLabelIds(getBoardLabels(definitions), undefined, input)),
  };
}

function createStickyFields(
  input: Extract<BoxInput, { type: 'sticky' }>,
  definitions: BoardDefinitions,
) {
  return {
    type: 'sticky' as const,
    text: normalizeRichText(input.text),
    ...(input.textAlign !== undefined ? { textAlign: input.textAlign } : {}),
    ...(input.fontSize !== undefined ? { fontSize: input.fontSize } : {}),
    ...createCardFields(input, definitions),
  };
}

function createShapeFields(
  input: Extract<BoxInput, { type: 'shape' }>,
  definitions: BoardDefinitions,
) {
  return {
    type: 'shape' as const,
    shape: input.shape ?? 'rectangle',
    text: normalizeRichText(input.text ?? ''),
    ...(input.fillStyle !== undefined ? { fillStyle: input.fillStyle } : {}),
    ...(input.borderStyle !== undefined ? { borderStyle: input.borderStyle } : {}),
    ...(input.borderColor !== undefined && input.borderColor !== null
      ? { borderColor: input.borderColor }
      : {}),
    ...(input.textAlign !== undefined ? { textAlign: input.textAlign } : {}),
    ...(input.fontSize !== undefined ? { fontSize: input.fontSize } : {}),
    ...createCardFields(input, definitions),
  };
}

function createImageFields(input: Extract<BoxInput, { type: 'image' }>) {
  return {
    type: 'image' as const,
    assetId: input.assetId,
    naturalWidth: input.naturalWidth,
    naturalHeight: input.naturalHeight,
    ...(input.alt !== undefined ? { alt: input.alt } : {}),
  };
}

function createBox(
  elements: BoardElements,
  id: string,
  input: BoxInput,
  definitions: BoardDefinitions,
): BoxElement {
  const size = inputSize(input, definitions);
  const placed =
    input.x === undefined || input.y === undefined
      ? findNonOverlappingPosition({ elements }, size.width, size.height, input.sectionId)
      : { x: input.x, y: input.y };
  const spatial = {
    id,
    x: input.x ?? placed.x,
    y: input.y ?? placed.y,
    ...size,
    sectionId: input.sectionId ?? null,
    zIndex: input.zIndex ?? nextZIndex(elements, input.type),
  };
  if (input.type === 'image') {
    return { ...spatial, ...createImageFields(input) };
  }
  const color = input.color ?? DEFAULT_COLORS[input.type];
  switch (input.type) {
    case 'sticky':
      return { ...spatial, color, ...createStickyFields(input, definitions) };
    case 'shape':
      return { ...spatial, color, ...createShapeFields(input, definitions) };
    case 'text':
      return {
        ...spatial,
        color,
        type: 'text',
        text: normalizeRichText(input.text),
        fontSize: input.fontSize ?? 'md',
        ...(input.textAlign !== undefined ? { textAlign: input.textAlign } : {}),
      };
    case 'section':
      return { ...spatial, color, type: 'section', title: input.title };
  }
}

function inputSize(input: BoxInput, definitions: BoardDefinitions): Size {
  if (input.type === 'image') {
    return defaultImageSize(input.naturalWidth, input.naturalHeight, {
      width: input.width,
      height: input.height,
    });
  }
  if (input.type === 'section') {
    const estimated = estimateElementSize('section', input.title, { width: input.width });
    return { width: estimated.width, height: input.height ?? estimated.height };
  }
  const labelNames =
    input.type === 'sticky' || input.type === 'shape'
      ? resolveLabelNames(getBoardLabels(definitions), input.labelIds)
      : undefined;
  const estimated = estimateElementSize(input.type, normalizeRichText(input.text ?? ''), {
    width: input.width,
    shape: input.type === 'shape' ? input.shape : undefined,
    fontSize: input.fontSize,
    labelNames,
  });
  return { width: estimated.width, height: input.height ?? estimated.height };
}

function nextZIndex(elements: BoardElements, type: ElementType): number {
  const isSection = type === 'section';
  const base = isSection ? SECTION_BASE_Z_INDEX : 0;
  return (
    Object.values(elements)
      .filter((element) => (isSection ? element.zIndex < 0 : element.zIndex >= 0))
      .reduce((max, { zIndex }) => Math.max(max, zIndex), base) + 1
  );
}

function omitClearedConnectorAndShapeFields(
  next: Record<string, unknown>,
): Record<string, unknown> {
  for (const field of ['borderColor', 'waypoint']) {
    if (next[field] === null) delete next[field];
  }
  return next;
}

export function updateElement(
  elements: BoardElements,
  current: BoardElement,
  patch: ElementPatch,
  definitions: BoardDefinitions,
): BoardElements {
  const changes = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  const unknownField = Object.keys(changes).find(
    (field) => !Object.hasOwn(FIELDS_BY_TYPE[current.type], field),
  );
  if (unknownField) {
    throw new BoardOperationError(
      'INVALID',
      `"${unknownField}" is not a field of ${current.type} "${current.id}"`,
    );
  }
  if (patch.labelIds && (patch.addLabelIds || patch.removeLabelIds)) {
    throw new BoardOperationError(
      'INVALID',
      '"labelIds" cannot be combined with "addLabelIds" or "removeLabelIds"',
    );
  }

  const next = omitClearedConnectorAndShapeFields({ ...current, ...changes });
  if (patch.text !== undefined) {
    next.text = normalizeRichText(patch.text);
  }
  if (isCard(current) && patch.properties) {
    const merged = mergeProperties(
      getBoardProperties(definitions),
      current.properties,
      patch.properties,
    );
    delete next.properties;
    Object.assign(next, propertiesField(merged));
  }
  if (isCard(current) && (patch.labelIds || patch.addLabelIds || patch.removeLabelIds)) {
    const labelIds = resolveLabelIds(getBoardLabels(definitions), current.labelIds, patch);
    delete next.labelIds;
    Object.assign(next, labelIdsField(labelIds));
  }
  // Parsing drops `addLabelIds` and `removeLabelIds`, which are not element fields.
  const updated = BoardElementSchema.parse(next);
  assertReferences(elements, updated);
  const fitted = fitToText(current, updated, patch, definitions);
  let result: BoardElements = { ...elements, [current.id]: fitted };

  if (fitted !== updated) result = growAncestorSections(result, current.id);
  if (patch.zIndex === undefined) result = raiseAboveParentSection(result, fitted);
  return result;
}

function hasTextMetricsChanged(current: BoardElement, updated: BoardElement): boolean {
  if (current.type !== updated.type) return false;
  if (!isRichTextElement(current) || !isRichTextElement(updated)) return false;
  if (current.width !== updated.width) return true;
  if (!richTextEqual(current.text, updated.text)) return true;
  if (current.fontSize !== updated.fontSize) return true;
  if (current.type === 'shape' && updated.type === 'shape') return current.shape !== updated.shape;
  return false;
}

/** Enlarges a box whose new text no longer fits, unless the patch sets the size itself. Never shrinks it. */
function fitToText(
  current: BoardElement,
  updated: BoardElement,
  patch: ElementPatch,
  definitions: BoardDefinitions,
): BoardElement {
  if (!isRichTextElement(updated) || !hasTextMetricsChanged(current, updated)) {
    return updated;
  }

  const options = {
    shape: updated.type === 'shape' ? updated.shape : undefined,
    fontSize: updated.fontSize,
    labelNames: isCard(updated)
      ? resolveLabelNames(getBoardLabels(definitions), updated.labelIds)
      : undefined,
  };
  // Plain text has no visible box, so it widens before wrapping. Other boxes keep the width the user sees.
  const width =
    updated.type === 'text' && patch.width === undefined
      ? Math.max(updated.width, estimateElementSize(updated.type, updated.text, options).width)
      : updated.width;
  const height =
    patch.height === undefined
      ? Math.max(
          updated.height,
          estimateElementSize(updated.type, updated.text, { ...options, width }).height,
        )
      : updated.height;
  return width === updated.width && height === updated.height
    ? updated
    : { ...updated, width, height };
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
export function deleteElement(
  elements: BoardElements,
  target: BoardElement,
  deletedIds: Set<string>,
): BoardElements {
  const result: BoardElements = {};
  for (const [id, element] of Object.entries(elements)) {
    const isAttached = element.type === 'connector' && connectorBoxIds(element).includes(target.id);
    if (id === target.id || isAttached) {
      deletedIds.add(id);
    } else {
      result[id] =
        element.sectionId === target.id
          ? { ...element, sectionId: target.sectionId ?? null }
          : element;
    }
  }
  return result;
}
