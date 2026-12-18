import {
  findPropertyValueProblem,
  getAncestorSectionIds,
  getBoardLabels,
  getBoardProperties,
  getElement,
  isCard,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type CardElement,
  type CardProperties,
  type ConnectorElement,
  type LabelDefinition,
  type PropertyDefinition,
  type UpdateBoardMetaInput,
} from '../../../shared';

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((key) => objA[key] !== undefined);
  const keysB = Object.keys(objB).filter((key) => objB[key] !== undefined);
  return (
    keysA.length === keysB.length &&
    keysA.every((key) => Object.hasOwn(objB, key) && deepEqual(objA[key], objB[key]))
  );
}

export interface BoardMetadataSnapshot {
  title: string;
  project?: string | null;
}

export function metadataDiff(
  from: BoardDocument,
  to: BoardMetadataSnapshot,
  current: BoardDocument = from,
): UpdateBoardMetaInput {
  const patch: UpdateBoardMetaInput = {};
  if (from.title !== to.title && current.title === from.title) {
    patch.title = to.title;
  }
  const fromProject = from.project ?? null;
  const toProject = to.project ?? null;
  const currentProject = current.project ?? null;
  if (fromProject !== toProject && currentProject === fromProject) {
    patch.project = toProject;
  }
  return patch;
}

function isValidSectionTarget(
  elements: BoardElements,
  elementId: string,
  sectionId: string | null | undefined,
): boolean {
  if (!sectionId) return true;
  if (sectionId === elementId) return false;
  const target = getElement(elements, sectionId);
  if (target?.type !== 'section') return false;
  return !elementId || !getAncestorSectionIds(elements, sectionId).includes(elementId);
}

export function resolveSurvivingSectionId(
  sectionId: string | null | undefined,
  sourceElements: BoardElements,
  targetElements: BoardElements,
  selfId?: string,
): string | null {
  let candidate = sectionId ?? null;
  const visited = new Set<string>();
  while (candidate && !visited.has(candidate)) {
    visited.add(candidate);
    if (isValidSectionTarget(targetElements, selfId ?? '', candidate)) {
      return candidate;
    }
    candidate = getElement(sourceElements, candidate)?.sectionId ?? null;
  }
  return null;
}

function normalizeElementShape(element: BoardElement): BoardElement {
  const sectionId = element.sectionId ?? null;
  if (element.type === 'connector') {
    const { label, ...rest } = element;
    return label ? { ...rest, label, sectionId } : { ...rest, sectionId };
  }
  return { ...element, sectionId };
}

function filterCardFields(
  element: CardElement,
  sectionId: string | null,
  liveProps: PropertyDefinition[],
  hasLabel: (id: string) => boolean,
): CardElement {
  const { properties, labelIds, ...rest } = element;
  const keptProperties: CardProperties = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (!findPropertyValueProblem(liveProps, key, value)) {
      keptProperties[key] = value;
    }
  }
  const keptLabels = labelIds?.filter(hasLabel);
  return {
    ...rest,
    sectionId,
    ...(Object.keys(keptProperties).length > 0 ? { properties: keptProperties } : {}),
    ...(keptLabels && keptLabels.length > 0 ? { labelIds: keptLabels } : {}),
  };
}

export function projectElementToBoard(
  element: BoardElement,
  sourceElements: BoardElements,
  targetBoard: BoardDocument,
): BoardElement {
  const liveProps = getBoardProperties(targetBoard);
  const liveLabelIds = new Set(getBoardLabels(targetBoard).map((label) => label.id));
  const projectedSectionId = resolveSurvivingSectionId(
    element.sectionId,
    sourceElements,
    targetBoard.elements,
    element.id,
  );
  if (!isCard(element)) {
    return normalizeElementShape({ ...element, sectionId: projectedSectionId });
  }
  return filterCardFields(element, projectedSectionId, liveProps, (id) => liveLabelIds.has(id));
}

export function elementsMatch(a: BoardElement, b: BoardElement): boolean {
  return deepEqual(normalizeElementShape(a), normalizeElementShape(b));
}

export function isValidConnectorEndpoint(
  elements: BoardElements,
  endpointId: string | null,
): boolean {
  if (endpointId === null) return true;
  const target = getElement(elements, endpointId);
  return target !== undefined && target.type !== 'connector';
}

export function normalizeScalarField(element: BoardElement, field: string): unknown {
  const record = element as Record<string, unknown>;
  if (field === 'sectionId') return element.sectionId ?? null;
  if (field === 'label' && element.type === 'connector') return element.label ?? '';
  if (element.type === 'connector') return record[field] ?? null;
  return record[field];
}

export function sanitizeRestoredElement(
  element: BoardElement,
  sourceElements: BoardElements,
  workingElements: BoardElements,
  liveProps: PropertyDefinition[],
  liveLabels: Map<string, LabelDefinition>,
): BoardElement | null {
  if (
    element.type === 'connector' &&
    (!isValidConnectorEndpoint(workingElements, element.fromId) ||
      !isValidConnectorEndpoint(workingElements, element.toId))
  ) {
    return null;
  }
  const sectionId = resolveSurvivingSectionId(
    element.sectionId,
    sourceElements,
    workingElements,
    element.id,
  );
  if (!isCard(element)) return { ...element, sectionId };
  return filterCardFields(element, sectionId, liveProps, (id) => liveLabels.has(id));
}

export function isPropertyUncontestedOnCards(
  from: BoardDocument,
  current: BoardDocument,
  propertyId: string,
): boolean {
  for (const liveEl of Object.values(current.elements)) {
    if (!isCard(liveEl)) continue;
    const fromEl = getElement(from.elements, liveEl.id);
    const fromVal = fromEl && isCard(fromEl) ? propertyValue(fromEl, propertyId) : undefined;
    if (!deepEqual(propertyValue(liveEl, propertyId), fromVal)) return false;
  }
  return true;
}

// An id and its anchor describe one endpoint. Never undo just half of that pair.
export function canRestoreField(field: string, live: BoardElement, expected: BoardElement) {
  const matches = (key: string) =>
    deepEqual(normalizeScalarField(live, key), normalizeScalarField(expected, key));
  if (field === 'fromId' || field === 'fromAnchor')
    return matches('fromId') && matches('fromAnchor');
  if (field === 'toId' || field === 'toAnchor') return matches('toId') && matches('toAnchor');
  return matches(field);
}

export function mergeCascadeDeletedConnector(
  old: ConnectorElement,
  target: ConnectorElement,
  liveBeforeBatch: ConnectorElement,
  projectedOld: ConnectorElement,
): ConnectorElement {
  const merged: ConnectorElement = { ...liveBeforeBatch };
  for (const field of [
    'fromId',
    'toId',
    'fromAnchor',
    'toAnchor',
    'waypoint',
    'lineStyle',
    'strokeWidth',
    'label',
    'startHead',
    'endHead',
    'color',
    'sectionId',
    'zIndex',
  ] as const) {
    if (deepEqual(normalizeScalarField(old, field), normalizeScalarField(target, field))) continue;
    if (!canRestoreField(field, liveBeforeBatch, projectedOld)) {
      continue;
    }
    if (field === 'label') {
      if (target.label) merged.label = target.label;
      else delete merged.label;
    } else if (field === 'sectionId') {
      merged.sectionId = target.sectionId ?? null;
    } else {
      Object.assign(merged, { [field]: target[field] });
    }
  }
  return merged;
}
