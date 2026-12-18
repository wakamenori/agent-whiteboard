import {
  applyOperations,
  getBoardLabels,
  getBoardProperties,
  getElement,
  inCreationOrder,
  isCard,
  propertyValue,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type ConnectorElement,
  type LabelDefinition,
  type PropertyDefinition,
} from '../../../shared';
import { buildSurvivingElementPatch, type ElementUpdateContext } from './undoPatch';
import {
  deepEqual,
  elementsMatch,
  isPropertyUncontestedOnCards,
  mergeCascadeDeletedConnector,
  metadataDiff,
  projectElementToBoard,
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

function restoreCascadeDeletedConnector(
  state: RestoreState,
  ctx: ElementUpdateContext,
  old: BoardElement,
  element: BoardElement,
  liveBeforeBatch: BoardElement,
  liveProps: PropertyDefinition[],
  liveLabels: Map<string, LabelDefinition>,
): void {
  if (
    element.type !== 'connector' ||
    old.type !== 'connector' ||
    liveBeforeBatch.type !== 'connector'
  ) {
    return;
  }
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
    restoreCascadeDeletedConnector(
      state,
      ctx,
      old,
      element,
      liveBeforeBatch,
      liveProps,
      liveLabels,
    );
    return;
  }
  if (liveWorking.type !== element.type || (old === element && liveWorking === liveBeforeBatch)) {
    return;
  }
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
  if (Object.keys(patch).length > 0) pushRestoreOp(state, { op: 'update', id, patch });
}

function pruneRetainedDeleteDependencies(
  workingElements: BoardElements,
  candidateDeleteIds: Set<string>,
): boolean {
  let changed = false;
  for (const element of Object.values(workingElements)) {
    if (candidateDeleteIds.has(element.id)) continue;
    if (element.type === 'connector') {
      if (element.fromId && candidateDeleteIds.delete(element.fromId)) changed = true;
      if (element.toId && candidateDeleteIds.delete(element.toId)) changed = true;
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
