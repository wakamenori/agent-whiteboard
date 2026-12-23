import {
  findPropertyValueProblem,
  getAncestorSectionIds,
  getBoardLabels,
  getBoardProperties,
  getElement,
  isCard,
  isRichTextElement,
  normalizeRichText,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type CardElement,
  type CardProperties,
  type ConnectorElement,
  type ConnectorEndpoint,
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

function stripDefaultStyleFields(element: BoardElement): BoardElement {
  const copy: Record<string, unknown> = { ...element, sectionId: element.sectionId ?? null };
  if (element.type === 'connector' && !element.label) delete copy.label;
  if (element.type === 'image' && !element.alt) delete copy.alt;
  if (element.type === 'shape') {
    if (element.fillStyle === 'solid') delete copy.fillStyle;
    if (element.borderStyle === 'solid') delete copy.borderStyle;
  }
  if (element.type === 'sticky' || element.type === 'shape') {
    if (element.textAlign === 'center') delete copy.textAlign;
    if (element.fontSize === 'md') delete copy.fontSize;
  }
  if (element.type === 'text' && element.textAlign === 'left') {
    delete copy.textAlign;
  }
  return copy as BoardElement;
}

function normalizeElementShape(element: BoardElement): BoardElement {
  return stripDefaultStyleFields(element);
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
  endpoint: ConnectorEndpoint,
): boolean {
  if (endpoint.kind === 'point') return true;
  const target = getElement(elements, endpoint.id);
  return target !== undefined && target.type !== 'connector';
}

const SCALAR_NORMALIZERS: Record<string, (element: BoardElement) => unknown> = {
  sectionId: (el) => el.sectionId ?? null,
  waypoint: (el) => (el.type === 'connector' ? (el.waypoint ?? null) : undefined),
  label: (el) => (el.type === 'connector' ? (el.label ?? '') : undefined),
  alt: (el) => (el.type === 'image' ? (el.alt ?? '') : undefined),
  borderColor: (el) => (el.type === 'shape' ? (el.borderColor ?? null) : undefined),
  fillStyle: (el) => (el.type === 'shape' ? (el.fillStyle ?? 'solid') : undefined),
  borderStyle: (el) => (el.type === 'shape' ? (el.borderStyle ?? 'solid') : undefined),
  textAlign: (el) =>
    isRichTextElement(el) ? (el.textAlign ?? (el.type === 'text' ? 'left' : 'center')) : undefined,
  fontSize: (el) => (isRichTextElement(el) ? (el.fontSize ?? 'md') : undefined),
  text: (el) => (isRichTextElement(el) ? normalizeRichText(el.text) : undefined),
};

export function normalizeScalarField(element: BoardElement, field: string): unknown {
  const normalize = Object.hasOwn(SCALAR_NORMALIZERS, field)
    ? SCALAR_NORMALIZERS[field]
    : undefined;
  return normalize ? normalize(element) : (element as Record<string, unknown>)[field];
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
    (!isValidConnectorEndpoint(workingElements, element.start) ||
      !isValidConnectorEndpoint(workingElements, element.end))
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

export function mergeCascadeDeletedConnector(
  old: ConnectorElement,
  target: ConnectorElement,
  liveBeforeBatch: ConnectorElement,
  projectedOld: ConnectorElement,
): ConnectorElement {
  const merged: ConnectorElement = { ...liveBeforeBatch };
  for (const field of [
    'start',
    'end',
    'routing',
    'strokeStyle',
    'strokeWidth',
    'waypoint',
    'label',
    'startHead',
    'endHead',
    'color',
    'sectionId',
    'zIndex',
  ] as const) {
    if (deepEqual(normalizeScalarField(old, field), normalizeScalarField(target, field))) continue;
    if (
      !deepEqual(
        normalizeScalarField(liveBeforeBatch, field),
        normalizeScalarField(projectedOld, field),
      )
    ) {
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
