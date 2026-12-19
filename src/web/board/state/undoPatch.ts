import {
  findPropertyValueProblem,
  isBox,
  isCard,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type CardElement,
  type CardPropertiesPatch,
  type ConnectorEndpoint,
  type ElementPatch,
  type LabelDefinition,
  type PropertyDefinition,
} from '../../../shared';
import {
  deepEqual,
  isValidConnectorEndpoint,
  normalizeScalarField,
  projectElementToBoard,
  resolveSurvivingSectionId,
} from './undoProjection';

export interface ElementUpdateContext {
  from: BoardDocument;
  to: BoardDocument;
  current: BoardDocument;
  toLabels: Map<string, LabelDefinition>;
}

function computeCardPropertiesPatch(
  old: CardElement,
  element: CardElement,
  liveBeforeBatch: CardElement,
  liveWorking: CardElement,
  projectedOld: CardElement,
  liveProps: PropertyDefinition[],
): CardPropertiesPatch | undefined {
  if (
    old.properties === element.properties &&
    liveWorking.properties === liveBeforeBatch.properties
  ) {
    return undefined;
  }
  const values: CardPropertiesPatch = {};
  const keys = new Set([
    ...Object.keys(old.properties ?? {}),
    ...Object.keys(element.properties ?? {}),
  ]);
  for (const key of keys) {
    const toVal = propertyValue(element, key);
    if (deepEqual(propertyValue(liveWorking, key), toVal)) continue;
    if (!deepEqual(propertyValue(liveBeforeBatch, key), propertyValue(projectedOld, key))) continue;
    const patchVal = toVal ?? null;
    if (!findPropertyValueProblem(liveProps, key, patchVal)) {
      values[key] = patchVal;
    }
  }
  return Object.keys(values).length > 0 ? values : undefined;
}

function applyCardLabelsPatch(
  patch: ElementPatch,
  old: CardElement,
  element: CardElement,
  liveBeforeBatch: CardElement,
  liveWorking: CardElement,
  projectedOld: CardElement,
  liveLabels: Map<string, LabelDefinition>,
  toLabels: Map<string, LabelDefinition>,
): void {
  const fromIds = old.labelIds ?? [];
  const toIds = element.labelIds ?? [];
  if (deepEqual(fromIds, toIds)) return;

  const liveIds = liveWorking.labelIds ?? [];
  if (deepEqual(liveBeforeBatch.labelIds ?? [], projectedOld.labelIds ?? [])) {
    const desired = toIds.filter((key) => liveLabels.has(key));
    if (!deepEqual(liveIds, desired)) patch.labelIds = desired;
    return;
  }

  const fromSet = new Set(fromIds);
  const toSet = new Set(toIds);
  const liveSet = new Set(liveIds);
  const added = toIds.filter(
    (key) => !fromSet.has(key) && !liveSet.has(key) && liveLabels.has(key) && toLabels.has(key),
  );
  const removed = fromIds.filter(
    (key) => !toSet.has(key) && liveSet.has(key) && liveLabels.has(key),
  );
  if (added.length > 0) patch.addLabelIds = added;
  if (removed.length > 0) patch.removeLabelIds = removed;
}

const SKIPPED_SCALAR_FIELDS = new Set(['id', 'type', 'properties', 'labelIds']);

function assignScalarPatchField(
  patch: ElementPatch,
  field: string,
  toVal: unknown,
  elementId: string,
  liveWorking: BoardElement,
  toElements: BoardElements,
  workingElements: BoardElements,
): void {
  if (field === 'sectionId') {
    const desiredSectionId = resolveSurvivingSectionId(
      (toVal as string | null) ?? null,
      toElements,
      workingElements,
      elementId,
    );
    if (!deepEqual(normalizeScalarField(liveWorking, 'sectionId'), desiredSectionId)) {
      patch.sectionId = desiredSectionId;
    }
    return;
  }
  if (field === 'start' || field === 'end') {
    if (isValidConnectorEndpoint(workingElements, toVal as ConnectorEndpoint)) {
      Object.assign(patch, { [field]: toVal });
    }
    return;
  }
  if (toVal !== undefined || field === 'borderColor') {
    Object.assign(patch, { [field]: toVal });
  }
}

function applyScalarFieldDiffs(
  patch: ElementPatch,
  old: BoardElement,
  element: BoardElement,
  liveBeforeBatch: BoardElement,
  liveWorking: BoardElement,
  projectedOld: BoardElement,
  toElements: BoardElements,
  workingElements: BoardElements,
): void {
  for (const field of new Set([...Object.keys(old), ...Object.keys(element)])) {
    if (SKIPPED_SCALAR_FIELDS.has(field)) continue;
    const oldVal = normalizeScalarField(old, field);
    const toVal = normalizeScalarField(element, field);
    if (deepEqual(oldVal, toVal) || deepEqual(normalizeScalarField(liveWorking, field), toVal)) {
      continue;
    }
    if (
      !deepEqual(
        normalizeScalarField(liveBeforeBatch, field),
        normalizeScalarField(projectedOld, field),
      )
    ) {
      continue;
    }
    assignScalarPatchField(
      patch,
      field,
      toVal,
      element.id,
      liveWorking,
      toElements,
      workingElements,
    );
  }
}

function pinBoxContentSize(
  patch: ElementPatch,
  element: BoardElement,
  liveBeforeBatch: BoardElement,
  liveWorking: BoardElement,
  projectedOld: BoardElement,
): void {
  if (
    element.type === 'section' ||
    !isBox(element) ||
    !isBox(liveBeforeBatch) ||
    !isBox(liveWorking) ||
    !isBox(projectedOld)
  ) {
    return;
  }
  if (patch.height === undefined) {
    patch.height = deepEqual(liveBeforeBatch.height, projectedOld.height)
      ? element.height
      : liveWorking.height;
  }
  if (element.type === 'text' && patch.width === undefined) {
    patch.width = deepEqual(liveBeforeBatch.width, projectedOld.width)
      ? element.width
      : liveWorking.width;
  }
}

function protectConflictedTextSize(
  patch: ElementPatch,
  old: BoardElement,
  element: BoardElement,
  liveWorking: BoardElement,
): void {
  if (!isBox(liveWorking) || patch.text !== undefined) return;
  const actionChangedText = !deepEqual(
    normalizeScalarField(old, 'text'),
    normalizeScalarField(element, 'text'),
  );
  if (!actionChangedText) return;
  if (typeof patch.height === 'number' && patch.height < liveWorking.height) {
    delete patch.height;
  }
  if (typeof patch.width === 'number' && patch.width < liveWorking.width) {
    delete patch.width;
  }
}

function pinRestoredGeometry(
  patch: ElementPatch,
  element: BoardElement,
  liveBeforeBatch: BoardElement,
  liveWorking: BoardElement,
  projectedOld: BoardElement,
): void {
  const hasContentResizeTrigger =
    patch.text !== undefined || patch.shape !== undefined || patch.fontSize !== undefined;
  if (hasContentResizeTrigger) {
    pinBoxContentSize(patch, element, liveBeforeBatch, liveWorking, projectedOld);
  }
  if (
    element.type === 'section' &&
    Object.keys(patch).length > 0 &&
    patch.zIndex === undefined &&
    deepEqual(liveBeforeBatch.zIndex, projectedOld.zIndex)
  ) {
    patch.zIndex = element.zIndex;
  }
}

export function buildSurvivingElementPatch(
  ctx: ElementUpdateContext,
  working: BoardDocument,
  old: BoardElement,
  element: BoardElement,
  liveBeforeBatch: BoardElement,
  liveWorking: BoardElement,
  liveProps: PropertyDefinition[],
  liveLabels: Map<string, LabelDefinition>,
): ElementPatch {
  const projectedOld = projectElementToBoard(old, ctx.from.elements, ctx.current);
  const patch: ElementPatch = {};
  if (
    isCard(old) &&
    isCard(element) &&
    isCard(liveBeforeBatch) &&
    isCard(liveWorking) &&
    isCard(projectedOld)
  ) {
    const propPatch = computeCardPropertiesPatch(
      old,
      element,
      liveBeforeBatch,
      liveWorking,
      projectedOld,
      liveProps,
    );
    if (propPatch) patch.properties = propPatch;
    applyCardLabelsPatch(
      patch,
      old,
      element,
      liveBeforeBatch,
      liveWorking,
      projectedOld,
      liveLabels,
      ctx.toLabels,
    );
  }
  applyScalarFieldDiffs(
    patch,
    old,
    element,
    liveBeforeBatch,
    liveWorking,
    projectedOld,
    ctx.to.elements,
    working.elements,
  );
  protectConflictedTextSize(patch, old, element, liveWorking);
  pinRestoredGeometry(patch, element, liveBeforeBatch, liveWorking, projectedOld);
  return patch;
}
