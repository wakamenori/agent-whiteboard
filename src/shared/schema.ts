import { z } from 'zod';

/**
 * Contract shared by the server, the CLI and the web client.
 *
 * Coordinates are absolute board pixels for every element, including children
 * of a section. Input schemas are strict so that a misspelled field fails
 * instead of being dropped.
 */

// Starting with an alphanumeric keeps `__proto__` out of `elements`.
const ElementIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid element id');
// Board ids may become file names, so dots and colons are not allowed.
const BoardIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'invalid board id');

export const COLOR_TOKENS = ['yellow', 'blue', 'green', 'pink', 'purple', 'orange', 'gray', 'white'] as const;
export const ColorTokenSchema = z.enum(COLOR_TOKENS);
export const ShapeKindSchema = z.enum(['rectangle', 'rounded', 'ellipse', 'diamond']);
export const FontSizeSchema = z.enum(['sm', 'md', 'lg', 'xl']);
export const ConnectorHeadSchema = z.enum(['none', 'arrow']);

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
});

export const ShapeElementSchema = z.object({
  ...boxFields,
  type: z.literal('shape'),
  shape: ShapeKindSchema,
  text: z.string(),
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
export type ConnectorHead = z.infer<typeof ConnectorHeadSchema>;
export type StickyElement = z.infer<typeof StickyElementSchema>;
export type ShapeElement = z.infer<typeof ShapeElementSchema>;
export type TextElement = z.infer<typeof TextElementSchema>;
export type SectionElement = z.infer<typeof SectionElementSchema>;
export type ConnectorElement = z.infer<typeof ConnectorElementSchema>;
export type BoardElement = z.infer<typeof BoardElementSchema>;
export type ElementType = BoardElement['type'];
/** Every element with its own position and size, i.e. everything but connectors. */
export type BoxElement = Exclude<BoardElement, ConnectorElement>;
export type BoardElements = Record<string, BoardElement>;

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

/** Explains why the references held by `element` are invalid, or returns null. */
export function findReferenceProblem(
  elements: BoardElements,
  element: BoardElement,
): { code: BoardOperationErrorCode; message: string } | null {
  if (element.type === 'connector') {
    for (const field of ['fromId', 'toId'] as const) {
      const target = getElement(elements, element[field]);
      if (!target) return { code: 'NOT_FOUND', message: `${field} "${element[field]}" does not exist` };
      if (target.type === 'connector') {
        return { code: 'INVALID', message: `${field} "${element[field]}" is a connector` };
      }
    }
  }
  if (element.sectionId) {
    const section = getElement(elements, element.sectionId);
    if (!section) return { code: 'NOT_FOUND', message: `sectionId "${element.sectionId}" does not exist` };
    if (section.type !== 'section') {
      return { code: 'INVALID', message: `sectionId "${element.sectionId}" is not a section` };
    }
    if (element.sectionId === element.id || getAncestorSectionIds(elements, element.sectionId).includes(element.id)) {
      return { code: 'INVALID', message: `section "${element.id}" cannot contain itself` };
    }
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
    elements: z.record(ElementIdSchema, BoardElementSchema),
  })
  .superRefine((board, ctx) => {
    for (const [key, element] of Object.entries(board.elements)) {
      const problem =
        key === element.id ? findReferenceProblem(board.elements, element)?.message : `key does not match id "${element.id}"`;
      if (problem) ctx.addIssue({ code: 'custom', path: ['elements', key], message: problem });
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

export const BoardStateResponseSchema = z.object({
  board: BoardDocumentSchema,
  selectedIds: z.array(ElementIdSchema),
});

export type BoardDocument = z.infer<typeof BoardDocumentSchema>;
export type BoardSummary = z.infer<typeof BoardSummarySchema>;
export type BoardStateResponse = z.infer<typeof BoardStateResponseSchema>;

export const CreateBoardInputSchema = z.strictObject({
  title: z.string().trim().min(1),
  project: z.string().trim().min(1).optional(),
});
export type CreateBoardInput = z.infer<typeof CreateBoardInputSchema>;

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
  z.strictObject({ ...optionalBoxInput, type: z.literal('sticky'), text: z.string() }),
  z.strictObject({
    ...optionalBoxInput,
    type: z.literal('shape'),
    shape: ShapeKindSchema.optional(),
    text: z.string().optional(),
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
]);

export const ApplyOperationsInputSchema = z.strictObject({
  operations: z.array(BoardOperationSchema).min(1),
});

export type UpsertElementInput = z.infer<typeof UpsertElementInputSchema>;
export type ElementPatch = z.infer<typeof ElementPatchSchema>;
export type LayoutDirection = z.infer<typeof LayoutDirectionSchema>;
export type BoardOperation = z.infer<typeof BoardOperationSchema>;
export type ApplyOperationsInput = z.infer<typeof ApplyOperationsInputSchema>;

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
  z.strictObject({ type: z.literal('subscribe'), boardId: BoardIdSchema }),
  z.strictObject({ type: z.literal('selection'), ...selectionFields }),
  z.strictObject({ type: z.literal('focus'), boardId: BoardIdSchema }),
]);

export const WsServerMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('board:updated'), board: BoardDocumentSchema }),
  z.strictObject({ type: z.literal('board:deleted'), boardId: BoardIdSchema }),
  z.strictObject({ type: z.literal('selection:updated'), ...selectionFields }),
]);

export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;
