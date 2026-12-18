import { z } from 'zod';
import { coordinate, dimension, ElementIdSchema, label, sectionId, zIndex } from './elementFields';

/**
 * Contract shared by the server, the CLI and the web client.
 *
 * Coordinates are absolute board pixels for every element, including children
 * of a section. Input schemas are strict so that a misspelled field fails
 * instead of being dropped.
 */

// Starting with an alphanumeric keeps `__proto__` out of card `properties`.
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

const BoardPointSchema = z.strictObject({ x: coordinate, y: coordinate });
const PortSchema = z.strictObject({
  side: z.enum(['n', 'e', 's', 'w']),
  offset: z.number().min(0).max(1),
});
export type Port = z.infer<typeof PortSchema>;
export type Anchor = Port | z.infer<typeof BoardPointSchema>;
const anchor = z.union([PortSchema, BoardPointSchema]).nullish();
export const LineStyleSchema = z.enum(['solid', 'dashed', 'dotted']);
export const connectorFields = {
  fromId: ElementIdSchema.nullable(),
  toId: ElementIdSchema.nullable(),
  fromAnchor: anchor,
  toAnchor: anchor,
  waypoint: BoardPointSchema.nullish(),
  lineStyle: LineStyleSchema.nullish(),
  strokeWidth: z.number().min(1).max(8).nullish(),
};

export const ConnectorElementSchema = z.object({
  id: ElementIdSchema,
  type: z.literal('connector'),
  ...connectorFields,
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
      const id = element[field];
      const position = field === 'fromId' ? element.fromAnchor : element.toAnchor;
      const free = !!position && 'x' in position;
      if ((id === null) !== free)
        return {
          code: 'INVALID',
          message: `${field} must be null exactly when its anchor is a board point`,
        };
      if (id === null) continue;
      const target = getElement(elements, id);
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

export type BoardOperationErrorCode = 'NOT_FOUND' | 'INVALID';

export type BoardDocument = z.infer<typeof BoardDocumentSchema>;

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
