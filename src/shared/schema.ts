import { z } from 'zod';

/**
 * Contract shared by the server, the CLI and the web client.
 *
 * Coordinates are absolute board pixels for every element, including children
 * of a section. Input schemas are strict so that a misspelled field fails
 * instead of being dropped.
 */

// Starting with an alphanumeric keeps `__proto__` out of `elements`.
const ElementIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid element id');
// The same format keeps `__proto__` out of card `properties`.
export const PropertyIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid property id');
export const LabelIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid label id');
// Board ids may become file names, so dots and colons are not allowed.
export const BoardIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'invalid board id');

export const LIGHT_COLOR_TOKENS = [
  'white',
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
] as const;
export const BOLD_COLOR_TOKENS = [
  'black',
  'gray-bold',
  'red-bold',
  'orange-bold',
  'yellow-bold',
  'green-bold',
  'teal-bold',
  'blue-bold',
  'purple-bold',
  'pink-bold',
] as const;
export const COLOR_TOKENS = [...LIGHT_COLOR_TOKENS, ...BOLD_COLOR_TOKENS] as const;
export const ColorTokenSchema = z.enum(COLOR_TOKENS);
export const ShapeKindSchema = z.enum(['rectangle', 'rounded', 'ellipse', 'diamond']);
export const FontSizeSchema = z.enum(['sm', 'md', 'lg', 'xl']);
export const ConnectorHeadSchema = z.enum(['none', 'arrow']);

export const PropertyTypeSchema = z.enum(['text', 'number']);
/** A column the user defines for the cards of one board. */
export const PropertyDefinitionSchema = z.strictObject({
  id: PropertyIdSchema,
  name: z.string().trim().min(1),
  type: PropertyTypeSchema,
});
export const PropertyValueSchema = z.union([z.string(), z.number().finite()]);
/** `null` unsets the value. */
export const PropertyPatchValueSchema = z.union([z.string(), z.number().finite(), z.null()]);
/** Values by property id. A missing key means unset, which is not the same as `0` or `""`. */
export const CardPropertiesSchema = z.record(PropertyIdSchema, PropertyValueSchema);
/** Merged key by key into the card's current values. */
export const CardPropertiesPatchSchema = z.record(PropertyIdSchema, PropertyPatchValueSchema);

/** A label the user defines for the cards of one board. */
export const LabelDefinitionSchema = z.strictObject({
  id: LabelIdSchema,
  name: z.string().trim().min(1),
  color: ColorTokenSchema,
});
/** Label ids in display order. A card without labels has no list at all. */
export const CardLabelIdsSchema = z.array(LabelIdSchema);

const coordinate = z.number();
const dimension = z.number().positive();
const sectionId = ElementIdSchema.nullable().optional();
const zIndex = z.number().int();
const label = z.string().optional();

const boxFields = {
  id: ElementIdSchema,
  x: coordinate,
  y: coordinate,
  width: dimension,
  height: dimension,
  color: ColorTokenSchema,
  sectionId,
  zIndex,
};

export const StickyElementSchema = z.object({
  ...boxFields,
  type: z.literal('sticky'),
  text: z.string(),
  properties: CardPropertiesSchema.optional(),
  labelIds: CardLabelIdsSchema.optional(),
});

export const ShapeElementSchema = z.object({
  ...boxFields,
  type: z.literal('shape'),
  shape: ShapeKindSchema,
  text: z.string(),
  properties: CardPropertiesSchema.optional(),
  labelIds: CardLabelIdsSchema.optional(),
});

export const TextElementSchema = z.object({
  ...boxFields,
  type: z.literal('text'),
  text: z.string(),
  fontSize: FontSizeSchema,
});

export const SectionElementSchema = z.object({
  ...boxFields,
  type: z.literal('section'),
  title: z.string(),
});

export const ConnectorElementSchema = z.object({
  id: ElementIdSchema,
  type: z.literal('connector'),
  fromId: ElementIdSchema,
  toId: ElementIdSchema,
  label,
  startHead: ConnectorHeadSchema,
  endHead: ConnectorHeadSchema,
  color: ColorTokenSchema,
  sectionId,
  zIndex,
});

export const BoardElementSchema = z.discriminatedUnion('type', [
  StickyElementSchema,
  ShapeElementSchema,
  TextElementSchema,
  SectionElementSchema,
  ConnectorElementSchema,
]);

export type ColorToken = z.infer<typeof ColorTokenSchema>;
export type ShapeKind = z.infer<typeof ShapeKindSchema>;
export type FontSize = z.infer<typeof FontSizeSchema>;
export type PropertyType = z.infer<typeof PropertyTypeSchema>;
export type PropertyDefinition = z.infer<typeof PropertyDefinitionSchema>;
export type PropertyValue = z.infer<typeof PropertyValueSchema>;
export type PropertyPatchValue = z.infer<typeof PropertyPatchValueSchema>;
export type CardProperties = z.infer<typeof CardPropertiesSchema>;
export type CardPropertiesPatch = z.infer<typeof CardPropertiesPatchSchema>;
export type LabelDefinition = z.infer<typeof LabelDefinitionSchema>;
export type StickyElement = z.infer<typeof StickyElementSchema>;
export type ShapeElement = z.infer<typeof ShapeElementSchema>;
export type SectionElement = z.infer<typeof SectionElementSchema>;
export type ConnectorElement = z.infer<typeof ConnectorElementSchema>;
export type BoardElement = z.infer<typeof BoardElementSchema>;
export type ElementType = BoardElement['type'];
/** Every element with its own position and size, i.e. everything but connectors. */
export type BoxElement = Exclude<BoardElement, ConnectorElement>;
/** Elements that can hold custom property values and labels. */
export type CardElement = StickyElement | ShapeElement;
export type BoardElements = Record<string, BoardElement>;

export function isCard(el: BoardElement): el is CardElement {
  return el.type === 'sticky' || el.type === 'shape';
}

/** Own-property lookup, so ids such as `constructor` never resolve to `Object.prototype`. */
export function getElement(elements: BoardElements, id: string): BoardElement | undefined {
  return Object.hasOwn(elements, id) ? elements[id] : undefined;
}

/** Ids of the sections that contain `id`, nearest first. */
export function getAncestorSectionIds(elements: BoardElements, id: string): string[] {
  const ancestors: string[] = [];
  let parentId = getElement(elements, id)?.sectionId;
  while (parentId && !ancestors.includes(parentId)) {
    ancestors.push(parentId);
    parentId = getElement(elements, parentId)?.sectionId;
  }
  return ancestors;
}

/** Sorts `items` so that each one follows everything it references: outer sections first, connectors last. */
export function inCreationOrder(elements: BoardElements, items: BoardElement[]): BoardElement[] {
  const rank = (el: BoardElement) =>
    el.type === 'connector'
      ? Number.POSITIVE_INFINITY
      : getAncestorSectionIds(elements, el.id).length;
  return [...items].sort((a, b) => rank(a) - rank(b));
}

/** Explains why the references held by `element` are invalid, or returns null. */
export function findReferenceProblem(
  elements: BoardElements,
  element: BoardElement,
): { code: BoardOperationErrorCode; message: string } | null {
  if (element.type === 'connector') {
    for (const field of ['fromId', 'toId'] as const) {
      const target = getElement(elements, element[field]);
      if (!target)
        return { code: 'NOT_FOUND', message: `${field} "${element[field]}" does not exist` };
      if (target.type === 'connector') {
        return { code: 'INVALID', message: `${field} "${element[field]}" is a connector` };
      }
    }
  }
  if (element.sectionId) {
    const section = getElement(elements, element.sectionId);
    if (!section)
      return { code: 'NOT_FOUND', message: `sectionId "${element.sectionId}" does not exist` };
    if (section.type !== 'section') {
      return { code: 'INVALID', message: `sectionId "${element.sectionId}" is not a section` };
    }
    if (
      element.sectionId === element.id ||
      getAncestorSectionIds(elements, element.sectionId).includes(element.id)
    ) {
      return { code: 'INVALID', message: `section "${element.id}" cannot contain itself` };
    }
  }
  return null;
}

/** Explains why a card cannot take `value` for the property `id`, or returns null. `null` fits every property. */
export function findPropertyValueProblem(
  definitions: PropertyDefinition[],
  id: string,
  value: PropertyPatchValue,
): { code: BoardOperationErrorCode; message: string } | null {
  const definition = definitions.find((candidate) => candidate.id === id);
  if (!definition) return { code: 'NOT_FOUND', message: `property "${id}" does not exist` };
  if (value === null) return null;
  if (definition.type === 'text' && typeof value !== 'string') {
    return { code: 'INVALID', message: `property "${id}" must be a string` };
  }
  if (definition.type === 'number' && !Number.isFinite(value)) {
    return { code: 'INVALID', message: `property "${id}" must be a finite number` };
  }
  return null;
}

export const BoardDocumentSchema = z
  .object({
    version: z.literal(1),
    id: BoardIdSchema,
    title: z.string(),
    project: z.string().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    /** Monotonically increasing write counter. Absent on legacy v1 files (treated as 1 via `getBoardRevision`). */
    revision: z.number().int().positive().optional(),
    /** Absent on boards that never defined a property. Read it with `getBoardProperties`. */
    properties: z.array(PropertyDefinitionSchema).optional(),
    /** Absent on boards that never defined a label. Read it with `getBoardLabels`. */
    labels: z.array(LabelDefinitionSchema).optional(),
    elements: z.record(ElementIdSchema, BoardElementSchema),
  })
  .superRefine((board, ctx) => {
    const definitions = board.properties ?? [];
    definitions.forEach(({ id }, index) => {
      if (definitions.findIndex((other) => other.id === id) !== index) {
        ctx.addIssue({
          code: 'custom',
          path: ['properties', index, 'id'],
          message: `duplicate property id "${id}"`,
        });
      }
    });
    const labels = board.labels ?? [];
    labels.forEach(({ id }, index) => {
      if (labels.findIndex((other) => other.id === id) !== index) {
        ctx.addIssue({
          code: 'custom',
          path: ['labels', index, 'id'],
          message: `duplicate label id "${id}"`,
        });
      }
    });
    for (const [key, element] of Object.entries(board.elements)) {
      const problem =
        key === element.id
          ? findReferenceProblem(board.elements, element)?.message
          : `key does not match id "${element.id}"`;
      if (problem) ctx.addIssue({ code: 'custom', path: ['elements', key], message: problem });
      if (!isCard(element)) continue;
      for (const [propertyId, value] of Object.entries(element.properties ?? {})) {
        const message = findPropertyValueProblem(definitions, propertyId, value)?.message;
        if (message)
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, 'properties', propertyId],
            message,
          });
      }
      element.labelIds?.forEach((labelId, index, labelIds) => {
        const path = ['elements', key, 'labelIds', index];
        if (labelIds.indexOf(labelId) !== index) {
          ctx.addIssue({ code: 'custom', path, message: `duplicate label id "${labelId}"` });
        }
        if (!labels.some(({ id }) => id === labelId)) {
          ctx.addIssue({ code: 'custom', path, message: `label "${labelId}" does not exist` });
        }
      });
    }
  });

export const BoardSummarySchema = z.object({
  id: BoardIdSchema,
  title: z.string(),
  project: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  elementCount: z.number().int().nonnegative(),
});

export const AppliedMutationSnapshotSchema = z.object({
  mutationId: z.string(),
  previousBoard: BoardDocumentSchema,
  board: BoardDocumentSchema,
});

export const BoardStateResponseSchema = z.object({
  board: BoardDocumentSchema,
  selectedIds: z.array(ElementIdSchema),
  appliedMutation: AppliedMutationSnapshotSchema.optional(),
});

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  focusedBoardId: BoardIdSchema.nullable(),
});

export const ListBoardsResponseSchema = z.object({
  boards: z.array(BoardSummarySchema),
  focusedBoardId: BoardIdSchema.nullable(),
});

export const CreateBoardResponseSchema = z.object({
  board: BoardDocumentSchema,
  url: z.string(),
});

export const UpdateBoardResponseSchema = z.object({
  board: BoardDocumentSchema,
  previousBoard: BoardDocumentSchema.optional(),
});

export const ApplyOperationsResponseSchema = z.object({
  board: BoardDocumentSchema,
  previousBoard: BoardDocumentSchema.optional(),
  createdIds: z.array(ElementIdSchema),
  deletedIds: z.array(ElementIdSchema),
});

export const DeleteBoardResponseSchema = z.object({
  deleted: z.literal(true),
  id: BoardIdSchema,
});

export const ApiErrorResponseSchema = z.looseObject({
  error: z.string().optional(),
});

export type AppliedMutationSnapshot = z.infer<typeof AppliedMutationSnapshotSchema>;
export type BoardDocument = z.infer<typeof BoardDocumentSchema>;
export type BoardSummary = z.infer<typeof BoardSummarySchema>;
export type BoardStateResponse = z.infer<typeof BoardStateResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ListBoardsResponse = z.infer<typeof ListBoardsResponseSchema>;
export type CreateBoardResponse = z.infer<typeof CreateBoardResponseSchema>;
export type UpdateBoardResponse = z.infer<typeof UpdateBoardResponseSchema>;
export type ApplyOperationsResponse = z.infer<typeof ApplyOperationsResponseSchema>;
export type DeleteBoardResponse = z.infer<typeof DeleteBoardResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export function getBoardRevision(board: Pick<BoardDocument, 'revision'>): number {
  return board.revision ?? 1;
}

export function getBoardProperties(board: Pick<BoardDocument, 'properties'>): PropertyDefinition[] {
  return board.properties ?? [];
}

export function getBoardLabels(board: Pick<BoardDocument, 'labels'>): LabelDefinition[] {
  return board.labels ?? [];
}

export function propertyValue(card: CardElement, id: string): PropertyValue | undefined {
  return card.properties && Object.hasOwn(card.properties, id) ? card.properties[id] : undefined;
}

export function getSectionTitle(
  element: Pick<BoardElement, 'sectionId'>,
  elements: BoardElements,
): string | undefined {
  const section = element.sectionId ? getElement(elements, element.sectionId) : undefined;
  return section?.type === 'section' ? section.title : undefined;
}

export const CreateBoardInputSchema = z.strictObject({
  title: z.string().trim().min(1),
  project: z.string().trim().min(1).optional(),
});
export type CreateBoardInput = z.infer<typeof CreateBoardInputSchema>;

/** A `null` project removes the board from its project. */
export const UpdateBoardMetaInputSchema = z
  .strictObject({
    title: CreateBoardInputSchema.shape.title.optional(),
    project: CreateBoardInputSchema.shape.project.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    error: 'expected title or project',
  });
export type UpdateBoardMetaInput = z.infer<typeof UpdateBoardMetaInputSchema>;

const optionalCommonInput = {
  id: ElementIdSchema.optional(),
  color: ColorTokenSchema.optional(),
  sectionId,
  zIndex: zIndex.optional(),
};

const optionalBoxInput = {
  ...optionalCommonInput,
  x: coordinate.optional(),
  y: coordinate.optional(),
  width: dimension.optional(),
  height: dimension.optional(),
};

export const UpsertElementInputSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...optionalBoxInput,
    type: z.literal('sticky'),
    text: z.string(),
    properties: CardPropertiesPatchSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...optionalBoxInput,
    type: z.literal('shape'),
    shape: ShapeKindSchema.optional(),
    text: z.string().optional(),
    properties: CardPropertiesPatchSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...optionalBoxInput,
    type: z.literal('text'),
    text: z.string(),
    fontSize: FontSizeSchema.optional(),
  }),
  z.strictObject({ ...optionalBoxInput, type: z.literal('section'), title: z.string() }),
  z.strictObject({
    ...optionalCommonInput,
    type: z.literal('connector'),
    fromId: ElementIdSchema,
    toId: ElementIdSchema,
    label,
    startHead: ConnectorHeadSchema.optional(),
    endHead: ConnectorHeadSchema.optional(),
  }),
]);

/** `id` and `type` are immutable. The reducer rejects fields the target's type does not have. */
export const ElementPatchSchema = z
  .strictObject({
    x: coordinate,
    y: coordinate,
    width: dimension,
    height: dimension,
    text: z.string(),
    title: z.string(),
    shape: ShapeKindSchema,
    fontSize: FontSizeSchema,
    fromId: ElementIdSchema,
    toId: ElementIdSchema,
    label: z.string(),
    startHead: ConnectorHeadSchema,
    endHead: ConnectorHeadSchema,
    color: ColorTokenSchema,
    sectionId: ElementIdSchema.nullable(),
    zIndex,
    properties: CardPropertiesPatchSchema,
    /** Replaces the whole list, so it cannot be combined with the two fields below. */
    labelIds: CardLabelIdsSchema,
    addLabelIds: CardLabelIdsSchema,
    /** Wins over `addLabelIds` for an id in both. */
    removeLabelIds: CardLabelIdsSchema,
  })
  .partial();

export const LayoutDirectionSchema = z.enum(['LR', 'TB']);

export const BoardOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('upsert'), element: UpsertElementInputSchema }),
  z.strictObject({ op: z.literal('update'), id: ElementIdSchema, patch: ElementPatchSchema }),
  z.strictObject({ op: z.literal('delete'), id: ElementIdSchema }),
  z.strictObject({
    op: z.literal('layout'),
    mode: z.enum(['flow', 'grid']),
    direction: LayoutDirectionSchema.optional(),
    sectionId,
    elementIds: z.array(ElementIdSchema).min(1).optional(),
    gap: z.number().nonnegative().optional(),
  }),
  /** Creates a property, or renames the one that already has this id. */
  z.strictObject({
    op: z.literal('defineProperty'),
    property: z.strictObject({
      id: PropertyIdSchema.optional(),
      name: z.string().trim().min(1),
      type: PropertyTypeSchema,
    }),
  }),
  /** Also removes the property's value from every card. */
  z.strictObject({ op: z.literal('deleteProperty'), id: PropertyIdSchema }),
  /** Creates a label, or changes the name and color of the one that already has this id. */
  z.strictObject({
    op: z.literal('defineLabel'),
    label: z.strictObject({
      id: LabelIdSchema.optional(),
      name: z.string().trim().min(1),
      color: ColorTokenSchema,
    }),
  }),
  /** Also removes the label from every card. */
  z.strictObject({ op: z.literal('deleteLabel'), id: LabelIdSchema }),
]);

export const ApplyOperationsInputSchema = z.strictObject({
  operations: z.array(BoardOperationSchema).min(1),
});

export type UpsertElementInput = z.infer<typeof UpsertElementInputSchema>;
export type ElementPatch = z.infer<typeof ElementPatchSchema>;
export type LayoutDirection = z.infer<typeof LayoutDirectionSchema>;
export type BoardOperation = z.infer<typeof BoardOperationSchema>;

export type BoardOperationErrorCode = 'NOT_FOUND' | 'INVALID';

/** A well-formed operation that the current board cannot accept. */
export class BoardOperationError extends Error {
  override readonly name = 'BoardOperationError';

  constructor(
    readonly code: BoardOperationErrorCode,
    message: string,
    /** Position of the failing operation in its batch. */
    readonly operationIndex?: number,
  ) {
    super(message);
  }
}

const selectionFields = { boardId: BoardIdSchema, selectedIds: z.array(ElementIdSchema) };

export const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('subscribe'),
    boardId: BoardIdSchema,
    pendingMutationId: z.string().optional(),
  }),
  z.strictObject({ type: z.literal('selection'), ...selectionFields }),
  z.strictObject({ type: z.literal('focus'), boardId: BoardIdSchema }),
]);

export const WsServerMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('board:updated'),
    board: BoardDocumentSchema,
    mutationId: z.string().optional(),
    previousBoard: BoardDocumentSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('mutation:applied'),
    boardId: BoardIdSchema,
    appliedMutation: AppliedMutationSnapshotSchema,
  }),
  z.strictObject({ type: z.literal('board:deleted'), boardId: BoardIdSchema }),
  z.strictObject({ type: z.literal('selection:updated'), ...selectionFields }),
]);

export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;
