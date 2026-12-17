import {
  applyOperations,
  findPropertyValueProblem,
  getBoardLabels,
  getBoardProperties,
  getElement,
  inCreationOrder,
  isBox,
  isCard,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type CardElement,
  type CardPropertiesPatch,
  type ConnectorElement,
  type ElementPatch,
  type LabelDefinition,
  type PropertyDefinition,
} from '../../shared';
import {
  deepEqual,
  elementsMatch,
  isPropertyUncontestedOnCards,
  isValidConnectorEndpoint,
  mergeCascadeDeletedConnector,
  metadataDiff,
  normalizeScalarField,
  projectElementToBoard,
  resolveSurvivingSectionId,
  sanitizeRestoredElement,
  type BoardMetadataSnapshot,
} from './undoProjection';

export { deepEqual, metadataDiff, type BoardMetadataSnapshot };

interface RestoreState {
  working: BoardDocument;
  operations: BoardOperation[];
}

function pushRestoreOp(state: RestoreState, op: BoardOperation): void {
  state.working = applyOperations(state.working, [op], state.working.updatedAt).board;
  state.operations.push(op);
}

function restoreRequiredProperties(
  state: RestoreState,
  from: BoardDocument,
  current: BoardDocument,
  fromProps: Map<string, PropertyDefinition>,
  toProps: Map<string, PropertyDefinition>,
): void {
  for (const [id, toProp] of toProps) {
    const fromProp = fromProps.get(id);
    const liveProp = getBoardProperties(state.working).find((prop) => prop.id === id);
    if (!fromProp) {
      if (!liveProp) pushRestoreOp(state, { op: 'defineProperty', property: toProp });
      continue;
    }
    if (fromProp.type !== toProp.type) {
      if (
        liveProp?.type === fromProp.type &&
        liveProp.name === fromProp.name &&
        isPropertyUncontestedOnCards(from, current, id)
      ) {
        pushRestoreOp(state, { op: 'deleteProperty', id });
        pushRestoreOp(state, { op: 'defineProperty', property: toProp });
      }
      continue;
    }
    if (
      fromProp.name !== toProp.name &&
      liveProp?.type === toProp.type &&
      liveProp.name === fromProp.name
    ) {
      pushRestoreOp(state, { op: 'defineProperty', property: toProp });
    }
  }
}

function restoreRequiredLabels(
  state: RestoreState,
  fromLabels: Map<string, LabelDefinition>,
  toLabels: Map<string, LabelDefinition>,
): void {
  for (const [id, toLabel] of toLabels) {
    const fromLabel = fromLabels.get(id);
    const liveLabel = getBoardLabels(state.working).find((label) => label.id === id);
    if (!fromLabel) {
      if (!liveLabel) pushRestoreOp(state, { op: 'defineLabel', label: toLabel });
      continue;
    }
    if (!liveLabel || (fromLabel.name === toLabel.name && fromLabel.color === toLabel.color)) {
      continue;
    }
    const nextName =
      fromLabel.name !== toLabel.name && liveLabel.name === fromLabel.name
        ? toLabel.name
        : liveLabel.name;
    const nextColor =
      fromLabel.color !== toLabel.color && liveLabel.color === fromLabel.color
        ? toLabel.color
        : liveLabel.color;
    if (nextName !== liveLabel.name || nextColor !== liveLabel.color) {
      pushRestoreOp(state, { op: 'defineLabel', label: { id, name: nextName, color: nextColor } });
    }
  }
}

function collectUncontestedPureDeletes(
  from: BoardDocument,
  to: BoardDocument,
  current: BoardDocument,
): Set<string> {
  const ids = new Set<string>();
  for (const [id, fromEl] of Object.entries(from.elements)) {
    if (getElement(to.elements, id)) continue;
    const liveEl = getElement(current.elements, id);
    if (!liveEl || liveEl.type !== fromEl.type) continue;
    if (elementsMatch(projectElementToBoard(fromEl, from.elements, current), liveEl)) {
      ids.add(id);
    }
  }
  return ids;
}

function isTypeChangeBlockedByThirdParty(
  id: string,
  fromEl: BoardElement,
  toElements: BoardElements,
  workingElements: BoardElements,
  uncontestedPureDeleteIds: ReadonlySet<string>,
): boolean {
  return Object.values(workingElements).some((other) => {
    if (other.id === id || uncontestedPureDeleteIds.has(other.id)) return false;
    if (getElement(toElements, other.id)) return false;
    const dependsAsConnector =
      other.type === 'connector' && (other.fromId === id || other.toId === id);
    const dependsAsChild = fromEl.type === 'section' && other.sectionId === id;
    return dependsAsConnector || dependsAsChild;
  });
}

function deleteSameIdTypeReplacements(
  state: RestoreState,
  from: BoardDocument,
  to: BoardDocument,
  current: BoardDocument,
  uncontestedPureDeleteIds: ReadonlySet<string>,
): void {
  for (const [id, fromEl] of Object.entries(from.elements)) {
    const toEl = getElement(to.elements, id);
    if (!toEl || fromEl.type === toEl.type) continue;
    const liveEl = getElement(current.elements, id);
    if (!liveEl || liveEl.type !== fromEl.type) continue;
    if (!elementsMatch(projectElementToBoard(fromEl, from.elements, current), liveEl)) continue;
    if (
      !isTypeChangeBlockedByThirdParty(
        id,
        fromEl,
        to.elements,
        state.working.elements,
        uncontestedPureDeleteIds,
      ) &&
      getElement(state.working.elements, id)
    ) {
      pushRestoreOp(state, { op: 'delete', id });
    }
  }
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
    if (field === 'id' || field === 'type' || field === 'properties' || field === 'labelIds') {
      continue;
    }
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
    if (field === 'sectionId') {
      const desiredSectionId = resolveSurvivingSectionId(
        (toVal as string | null) ?? null,
        toElements,
        workingElements,
        element.id,
      );
      if (!deepEqual(normalizeScalarField(liveWorking, 'sectionId'), desiredSectionId)) {
        patch.sectionId = desiredSectionId;
      }
    } else if (
      (field !== 'fromId' && field !== 'toId') ||
      isValidConnectorEndpoint(workingElements, toVal as string)
    ) {
      Object.assign(patch, { [field]: toVal });
    }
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
  if (
    hasContentResizeTrigger &&
    element.type !== 'section' &&
    isBox(element) &&
    isBox(liveBeforeBatch) &&
    isBox(liveWorking) &&
    isBox(projectedOld)
  ) {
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
  if (
    element.type === 'section' &&
    Object.keys(patch).length > 0 &&
    patch.zIndex === undefined &&
    deepEqual(liveBeforeBatch.zIndex, projectedOld.zIndex)
  ) {
    patch.zIndex = element.zIndex;
  }
}

interface ElementUpdateContext {
  from: BoardDocument;
  to: BoardDocument;
  current: BoardDocument;
  toLabels: Map<string, LabelDefinition>;
}

function buildSurvivingElementPatch(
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
  pinRestoredGeometry(patch, element, liveBeforeBatch, liveWorking, projectedOld);
  return patch;
}

function restoreSingleTargetElement(
  state: RestoreState,
  ctx: ElementUpdateContext,
  element: BoardElement,
): void {
  const { id } = element;
  const old = getElement(ctx.from.elements, id);
  const liveBeforeBatch = getElement(ctx.current.elements, id);
  const liveWorking = getElement(state.working.elements, id);
  const liveProps = getBoardProperties(state.working);
  const liveLabels = new Map(getBoardLabels(state.working).map((label) => [label.id, label]));

  if (!old || old.type !== element.type) {
    if (liveWorking) return;
    const restored = sanitizeRestoredElement(
      element,
      ctx.to.elements,
      state.working.elements,
      liveProps,
      liveLabels,
    );
    if (restored) pushRestoreOp(state, { op: 'upsert', element: restored });
    return;
  }

  if (!liveBeforeBatch || liveBeforeBatch.type !== element.type) return;

  if (!liveWorking) {
    if (
      element.type === 'connector' &&
      old.type === 'connector' &&
      liveBeforeBatch.type === 'connector'
    ) {
      const projectedOld = projectElementToBoard(
        old,
        ctx.from.elements,
        ctx.current,
      ) as ConnectorElement;
      const merged = mergeCascadeDeletedConnector(old, element, liveBeforeBatch, projectedOld);
      const restored = sanitizeRestoredElement(
        merged,
        ctx.to.elements,
        state.working.elements,
        liveProps,
        liveLabels,
      );
      if (restored) pushRestoreOp(state, { op: 'upsert', element: restored });
    }
    return;
  }

  if (liveWorking.type !== element.type) return;
  if (old === element && liveWorking === liveBeforeBatch) return;

  const patch = buildSurvivingElementPatch(
    ctx,
    state.working,
    old,
    element,
    liveBeforeBatch,
    liveWorking,
    liveProps,
    liveLabels,
  );
  if (Object.keys(patch).length > 0) {
    pushRestoreOp(state, { op: 'update', id, patch });
  }
}

function pruneRetainedDeleteDependencies(
  workingElements: BoardElements,
  candidateDeleteIds: Set<string>,
): boolean {
  let changed = false;
  for (const element of Object.values(workingElements)) {
    if (candidateDeleteIds.has(element.id)) continue;
    if (element.type === 'connector') {
      if (candidateDeleteIds.delete(element.fromId)) changed = true;
      if (candidateDeleteIds.delete(element.toId)) changed = true;
    }
    if (element.sectionId && candidateDeleteIds.delete(element.sectionId)) {
      changed = true;
    }
  }
  return changed;
}

function deleteUncontestedRemovedElements(
  state: RestoreState,
  uncontestedPureDeleteIds: ReadonlySet<string>,
): void {
  const candidateDeleteIds = new Set(
    [...uncontestedPureDeleteIds].filter(
      (id) => getElement(state.working.elements, id) !== undefined,
    ),
  );
  while (pruneRetainedDeleteDependencies(state.working.elements, candidateDeleteIds)) {
    // Repeat until dependency closure stabilizes.
  }
  for (const id of candidateDeleteIds) {
    if (getElement(state.working.elements, id)) {
      pushRestoreOp(state, { op: 'delete', id });
    }
  }
}

function deleteUnusedRemovedDefinitions(
  state: RestoreState,
  fromProps: Map<string, PropertyDefinition>,
  toProps: Map<string, PropertyDefinition>,
  fromLabels: Map<string, LabelDefinition>,
  toLabels: Map<string, LabelDefinition>,
): void {
  for (const [id, fromProp] of fromProps) {
    if (toProps.has(id)) continue;
    const liveProp = getBoardProperties(state.working).find((prop) => prop.id === id);
    if (!liveProp || liveProp.name !== fromProp.name || liveProp.type !== fromProp.type) continue;
    const stillUsed = Object.values(state.working.elements).some(
      (el) => isCard(el) && propertyValue(el, id) !== undefined,
    );
    if (!stillUsed) pushRestoreOp(state, { op: 'deleteProperty', id });
  }

  for (const [id, fromLabel] of fromLabels) {
    if (toLabels.has(id)) continue;
    const liveLabel = getBoardLabels(state.working).find((label) => label.id === id);
    if (!liveLabel || liveLabel.name !== fromLabel.name || liveLabel.color !== fromLabel.color) {
      continue;
    }
    const stillAttached = Object.values(state.working.elements).some(
      (el) => isCard(el) && (el.labelIds?.includes(id) ?? false),
    );
    if (!stillAttached) pushRestoreOp(state, { op: 'deleteLabel', id });
  }
}

/** Restore just the fields affected by this action, preserving unrelated and subsequent live changes. */
export function restore(
  from: BoardDocument,
  to: BoardDocument,
  current: BoardDocument,
): BoardOperation[] {
  const state: RestoreState = { working: current, operations: [] };
  const fromProps = new Map(getBoardProperties(from).map((prop) => [prop.id, prop]));
  const toProps = new Map(getBoardProperties(to).map((prop) => [prop.id, prop]));
  const fromLabels = new Map(getBoardLabels(from).map((label) => [label.id, label]));
  const toLabels = new Map(getBoardLabels(to).map((label) => [label.id, label]));

  restoreRequiredProperties(state, from, current, fromProps, toProps);
  restoreRequiredLabels(state, fromLabels, toLabels);

  const uncontestedPureDeleteIds = collectUncontestedPureDeletes(from, to, current);
  deleteSameIdTypeReplacements(state, from, to, current, uncontestedPureDeleteIds);

  const ctx: ElementUpdateContext = { from, to, current, toLabels };
  for (const element of inCreationOrder(to.elements, Object.values(to.elements))) {
    restoreSingleTargetElement(state, ctx, element);
  }

  deleteUncontestedRemovedElements(state, uncontestedPureDeleteIds);
  deleteUnusedRemovedDefinitions(state, fromProps, toProps, fromLabels, toLabels);

  return state.operations;
}
