import { nanoid } from 'nanoid';
import { BoardOperationError, type BoardOperation, type ElementPatch } from './protocol';
import {
  findPropertyValueProblem,
  isCard,
  type BoardElements,
  type CardProperties,
  type CardPropertiesPatch,
  type LabelDefinition,
  type PropertyDefinition,
} from './schema';

export type PropertyInput = Extract<BoardOperation, { op: 'defineProperty' }>['property'];
export type LabelInput = Extract<BoardOperation, { op: 'defineLabel' }>['label'];
export type LabelIdsPatch = Pick<ElementPatch, 'labelIds' | 'addLabelIds' | 'removeLabelIds'>;

/** Patch fields that edit `labelIds` and are not stored themselves. */
export const LABEL_EDIT_FIELDS = { addLabelIds: true, removeLabelIds: true };
export const CARD_ONLY_FIELDS = ['properties', 'labelIds', ...Object.keys(LABEL_EDIT_FIELDS)];

export function defineProperty(
  definitions: PropertyDefinition[],
  { id, name, type }: PropertyInput,
): PropertyDefinition[] {
  const existing = definitions.find((definition) => definition.id === id);
  if (!existing) return [...definitions, { id: id ?? `prop_${nanoid(8)}`, name, type }];
  if (existing.type !== type) {
    throw new BoardOperationError(
      'INVALID',
      `property "${existing.id}" has type ${existing.type}, which cannot change to ${type}`,
    );
  }
  return definitions.map((definition) =>
    definition === existing ? { ...existing, name } : definition,
  );
}

export function deleteProperty(
  definitions: PropertyDefinition[],
  id: string,
): PropertyDefinition[] {
  if (!definitions.some((definition) => definition.id === id)) {
    throw new BoardOperationError('NOT_FOUND', `property "${id}" does not exist`);
  }
  return definitions.filter((definition) => definition.id !== id);
}

export function removePropertyValues(elements: BoardElements, propertyId: string): BoardElements {
  const result: BoardElements = {};
  for (const [id, element] of Object.entries(elements)) {
    if (isCard(element) && element.properties && Object.hasOwn(element.properties, propertyId)) {
      const { properties, ...card } = element;
      const { [propertyId]: _removed, ...remaining } = properties;
      result[id] = { ...card, ...propertiesField(remaining) };
    } else {
      result[id] = element;
    }
  }
  return result;
}

/** Keys that the patch does not mention keep their value, and `null` removes a key. */
export function mergeProperties(
  definitions: PropertyDefinition[],
  current: CardProperties | undefined,
  patch: CardPropertiesPatch | undefined,
): CardProperties {
  const merged = { ...current };
  for (const [id, value] of Object.entries(patch ?? {})) {
    const problem = findPropertyValueProblem(definitions, id, value);
    if (problem) throw new BoardOperationError(problem.code, problem.message);
    if (value === null) delete merged[id];
    else merged[id] = value;
  }
  return merged;
}

/** A card without values has no `properties` key at all. */
export function propertiesField(properties: CardProperties): { properties?: CardProperties } {
  return Object.keys(properties).length > 0 ? { properties } : {};
}

/** Cards refer to a label by id, so they keep it when its name or color changes. */
export function defineLabel(
  definitions: LabelDefinition[],
  { id, name, color }: LabelInput,
): LabelDefinition[] {
  if (id === undefined || !definitions.some((definition) => definition.id === id)) {
    return [...definitions, { id: id ?? `lbl_${nanoid(8)}`, name, color }];
  }
  return definitions.map((definition) => (definition.id === id ? { id, name, color } : definition));
}

function requireLabel(definitions: LabelDefinition[], id: string): void {
  if (!definitions.some((definition) => definition.id === id)) {
    throw new BoardOperationError('NOT_FOUND', `label "${id}" does not exist`);
  }
}

export function deleteLabel(definitions: LabelDefinition[], id: string): LabelDefinition[] {
  requireLabel(definitions, id);
  return definitions.filter((definition) => definition.id !== id);
}

export function detachLabel(elements: BoardElements, labelId: string): BoardElements {
  const result: BoardElements = {};
  for (const [id, element] of Object.entries(elements)) {
    if (isCard(element) && element.labelIds?.includes(labelId)) {
      const { labelIds, ...card } = element;
      result[id] = { ...card, ...labelIdsField(labelIds.filter((other) => other !== labelId)) };
    } else {
      result[id] = element;
    }
  }
  return result;
}

/** Replaces or edits the list, without duplicates and in the order the labels were attached. */
export function resolveLabelIds(
  definitions: LabelDefinition[],
  current: string[] | undefined,
  { labelIds, addLabelIds = [], removeLabelIds = [] }: LabelIdsPatch,
): string[] {
  for (const id of [...(labelIds ?? []), ...addLabelIds, ...removeLabelIds])
    requireLabel(definitions, id);
  const attached = new Set([...(labelIds ?? current ?? []), ...addLabelIds]);
  for (const id of removeLabelIds) attached.delete(id);
  return [...attached];
}

/** A card without labels has no `labelIds` key at all. */
export function labelIdsField(labelIds: string[]): { labelIds?: string[] } {
  return labelIds.length > 0 ? { labelIds } : {};
}
