import { z } from 'zod';
import { coordinate, dimension, ElementIdSchema, label, sectionId, zIndex } from './elementFields';
import { AssetIdSchema, ImageMimeTypeSchema } from './imageHeader';
import { RichTextSchema } from './richText';
import {
  BOARD_SCHEMA_VERSION,
  BoardDocumentSchema,
  BoardIdSchema,
  BorderStyleSchema,
  CardLabelIdsSchema,
  CardPropertiesPatchSchema,
  ColorTokenSchema,
  ConnectorEndpointSchema,
  ConnectorHeadSchema,
  ConnectorRoutingInputSchema,
  ConnectorWaypointSchema,
  FillStyleSchema,
  FontSizeSchema,
  LabelIdSchema,
  PropertyIdSchema,
  PropertyTypeSchema,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthValueSchema,
  TextAlignSchema,
  type BoardOperationErrorCode,
} from './schema';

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

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  schemaVersion: z.literal(BOARD_SCHEMA_VERSION),
  focusedBoardId: BoardIdSchema.nullable(),
  buildId: z.string().optional(),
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

export const UploadAssetResponseSchema = z.object({
  assetId: AssetIdSchema,
  mimeType: ImageMimeTypeSchema,
  width: dimension,
  height: dimension,
  sizeBytes: z.number().int().positive(),
  url: z.string(),
});

export const ApiErrorResponseSchema = z.looseObject({
  error: z.string().optional(),
});

export type BoardSummary = z.infer<typeof BoardSummarySchema>;
export type BoardStateResponse = z.infer<typeof BoardStateResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ListBoardsResponse = z.infer<typeof ListBoardsResponseSchema>;
export type CreateBoardResponse = z.infer<typeof CreateBoardResponseSchema>;
export type UpdateBoardResponse = z.infer<typeof UpdateBoardResponseSchema>;
export type ApplyOperationsResponse = z.infer<typeof ApplyOperationsResponseSchema>;
export type DeleteBoardResponse = z.infer<typeof DeleteBoardResponseSchema>;
export type UploadAssetResponse = z.infer<typeof UploadAssetResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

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
  sectionId,
  zIndex: zIndex.optional(),
};

const optionalSpatialInput = {
  ...optionalCommonInput,
  x: coordinate.optional(),
  y: coordinate.optional(),
  width: dimension.optional(),
  height: dimension.optional(),
};

export const UpsertElementInputSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...optionalSpatialInput,
    color: ColorTokenSchema.optional(),
    type: z.literal('sticky'),
    text: RichTextSchema,
    textAlign: TextAlignSchema.optional(),
    fontSize: FontSizeSchema.optional(),
    properties: CardPropertiesPatchSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...optionalSpatialInput,
    color: ColorTokenSchema.optional(),
    type: z.literal('shape'),
    shape: ShapeKindSchema.optional(),
    text: RichTextSchema.optional(),
    fillStyle: FillStyleSchema.optional(),
    borderStyle: BorderStyleSchema.optional(),
    borderColor: ColorTokenSchema.nullable().optional(),
    textAlign: TextAlignSchema.optional(),
    fontSize: FontSizeSchema.optional(),
    properties: CardPropertiesPatchSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...optionalSpatialInput,
    color: ColorTokenSchema.optional(),
    type: z.literal('text'),
    text: RichTextSchema,
    fontSize: FontSizeSchema.optional(),
    textAlign: TextAlignSchema.optional(),
  }),
  z.strictObject({
    ...optionalSpatialInput,
    color: ColorTokenSchema.optional(),
    type: z.literal('section'),
    title: z.string(),
  }),
  z.strictObject({
    ...optionalCommonInput,
    color: ColorTokenSchema.optional(),
    type: z.literal('connector'),
    start: ConnectorEndpointSchema,
    end: ConnectorEndpointSchema,
    waypoint: ConnectorWaypointSchema.nullable().optional(),
    routing: ConnectorRoutingInputSchema.optional(),
    strokeStyle: StrokeStyleSchema.optional(),
    strokeWidth: StrokeWidthValueSchema.optional(),
    label,
    startHead: ConnectorHeadSchema.optional(),
    endHead: ConnectorHeadSchema.optional(),
  }),
  z.strictObject({
    ...optionalSpatialInput,
    type: z.literal('image'),
    assetId: AssetIdSchema,
    naturalWidth: dimension,
    naturalHeight: dimension,
    alt: z.string().optional(),
  }),
]);

/** `id` and `type` are immutable. The reducer rejects fields the target's type does not have. */
export const ElementPatchSchema = z
  .strictObject({
    x: coordinate,
    y: coordinate,
    width: dimension,
    height: dimension,
    text: RichTextSchema,
    title: z.string(),
    shape: ShapeKindSchema,
    fontSize: FontSizeSchema,
    fillStyle: FillStyleSchema,
    borderStyle: BorderStyleSchema,
    borderColor: ColorTokenSchema.nullable(),
    textAlign: TextAlignSchema,
    start: ConnectorEndpointSchema,
    end: ConnectorEndpointSchema,
    /** `null` removes the waypoint. */
    waypoint: ConnectorWaypointSchema.nullable(),
    routing: ConnectorRoutingInputSchema,
    strokeStyle: StrokeStyleSchema,
    strokeWidth: StrokeWidthValueSchema,
    label,
    startHead: ConnectorHeadSchema,
    endHead: ConnectorHeadSchema,
    assetId: AssetIdSchema,
    naturalWidth: dimension,
    naturalHeight: dimension,
    alt: z.string(),
    color: ColorTokenSchema,
    sectionId,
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
    columns: z.number().int().positive().optional(),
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
  z.strictObject({
    type: z.literal('board:updated'),
    board: BoardDocumentSchema,
    mutationId: z.string().optional(),
    previousBoard: BoardDocumentSchema.optional(),
  }),
  z.strictObject({ type: z.literal('board:deleted'), boardId: BoardIdSchema }),
  z.strictObject({ type: z.literal('selection:updated'), ...selectionFields }),
]);

export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;
