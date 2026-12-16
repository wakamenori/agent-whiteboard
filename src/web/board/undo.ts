import {
  applyOperations,
  findPropertyValueProblem,
  getAncestorSectionIds,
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
  type CardProperties,
  type CardPropertiesPatch,
  type ConnectorElement,
  type ElementPatch,
  type LabelDefinition,
  type PropertyDefinition,
  type UpdateBoardMetaInput,
} from '../../shared';

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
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

function resolveSurvivingSectionId(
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

function projectElementToBoard(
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

  const { properties, labelIds, ...rest } = element;
  const keptProperties: CardProperties = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (!findPropertyValueProblem(liveProps, key, value)) {
      keptProperties[key] = value;
    }
  }
  const keptLabels = labelIds?.filter((id) => liveLabelIds.has(id));
  return {
    ...rest,
    sectionId: projectedSectionId,
    ...(Object.keys(keptProperties).length > 0 ? { properties: keptProperties } : {}),
    ...(keptLabels && keptLabels.length > 0 ? { labelIds: keptLabels } : {}),
  };
}

function elementsMatch(a: BoardElement, b: BoardElement): boolean {
  return deepEqual(normalizeElementShape(a), normalizeElementShape(b));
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

function isValidConnectorEndpoint(elements: BoardElements, endpointId: string): boolean {
  const target = getElement(elements, endpointId);
  return target !== undefined && target.type !== 'connector';
}

function normalizeScalarField(element: BoardElement, field: string): unknown {
  const record = element as Record<string, unknown>;
  if (field === 'sectionId') return element.sectionId ?? null;
  if (field === 'label' && element.type === 'connector') return element.label ?? '';
  return record[field];
}

function sanitizeRestoredElement(
  element: BoardElement,
  sourceElements: BoardElements,
  workingElements: BoardElements,
  liveProps: PropertyDefinition[],
  liveLabels: Map<string, LabelDefinition>,
): BoardElement | null {
  if (element.type === 'connector') {
    if (
      !isValidConnectorEndpoint(workingElements, element.fromId) ||
      !isValidConnectorEndpoint(workingElements, element.toId)
    ) {
      return null;
    }
  }
  const sectionId = resolveSurvivingSectionId(
    element.sectionId,
    sourceElements,
    workingElements,
    element.id,
  );

  if (!isCard(element)) {
    return { ...element, sectionId };
  }

  const { properties, labelIds, ...rest } = element;
  const cleanProps: CardProperties = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (!findPropertyValueProblem(liveProps, key, value)) {
      cleanProps[key] = value;
    }
  }
  const cleanLabels = labelIds?.filter((key) => liveLabels.has(key));
  return {
    ...rest,
    sectionId,
    ...(Object.keys(cleanProps).length > 0 ? { properties: cleanProps } : {}),
    ...(cleanLabels && cleanLabels.length > 0 ? { labelIds: cleanLabels } : {}),
  };
}

function isPropertyUncontestedOnCards(
  from: BoardDocument,
  current: BoardDocument,
  propertyId: string,
): boolean {
  for (const liveEl of Object.values(current.elements)) {
    if (!isCard(liveEl)) continue;
    const fromEl = getElement(from.elements, liveEl.id);
    const fromVal = fromEl && isCard(fromEl) ? propertyValue(fromEl, propertyId) : undefined;
    if (!deepEqual(propertyValue(liveEl, propertyId), fromVal)) {
      return false;
    }
  }
  return true;
}

function mergeCascadeDeletedConnector(
  old: ConnectorElement,
  target: ConnectorElement,
  liveBeforeBatch: ConnectorElement,
  projectedOld: ConnectorElement,
): ConnectorElement {
  const merged: ConnectorElement = { ...liveBeforeBatch };
  for (const field of [
    'fromId',
    'toId',
    'label',
    'startHead',
    'endHead',
    'color',
    'sectionId',
    'zIndex',
  ] as const) {
    const oldVal = normalizeScalarField(old, field);
    const toVal = normalizeScalarField(target, field);
    if (deepEqual(oldVal, toVal)) continue;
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

/** Restore just the fields affected by this action, preserving unrelated and subsequent live changes. */
export function restore(
  from: BoardDocument,
  to: BoardDocument,
  current: BoardDocument,
): BoardOperation[] {
  const operations: BoardOperation[] = [];
  let working = current;

  const pushOp = (op: BoardOperation) => {
    working = applyOperations(working, [op]).board;
    operations.push(op);
  };

  // Phase 1: Ensure property definitions required by `to` exist with compatible types.
  const fromProps = new Map(getBoardProperties(from).map((prop) => [prop.id, prop]));
  const toProps = new Map(getBoardProperties(to).map((prop) => [prop.id, prop]));
  for (const [id, toProp] of toProps) {
    const fromProp = fromProps.get(id);
    const liveProp = getBoardProperties(working).find((prop) => prop.id === id);
    if (!fromProp) {
      if (!liveProp) pushOp({ op: 'defineProperty', property: toProp });
    } else if (fromProp.type !== toProp.type) {
      if (
        liveProp &&
        liveProp.type === fromProp.type &&
        liveProp.name === fromProp.name &&
        isPropertyUncontestedOnCards(from, current, id)
      ) {
        pushOp({ op: 'deleteProperty', id });
        pushOp({ op: 'defineProperty', property: toProp });
      }
    } else if (
      fromProp.name !== toProp.name &&
      liveProp?.type === toProp.type &&
      liveProp.name === fromProp.name
    ) {
      pushOp({ op: 'defineProperty', property: toProp });
    }
  }

  // Phase 2: Ensure label definitions required by `to` exist.
  const fromLabels = new Map(getBoardLabels(from).map((label) => [label.id, label]));
  const toLabels = new Map(getBoardLabels(to).map((label) => [label.id, label]));
  for (const [id, toLabel] of toLabels) {
    const fromLabel = fromLabels.get(id);
    const liveLabel = getBoardLabels(working).find((label) => label.id === id);
    if (!fromLabel) {
      if (!liveLabel) pushOp({ op: 'defineLabel', label: toLabel });
    } else if (
      liveLabel &&
      (fromLabel.name !== toLabel.name || fromLabel.color !== toLabel.color)
    ) {
      const nextName =
        fromLabel.name !== toLabel.name && liveLabel.name === fromLabel.name
          ? toLabel.name
          : liveLabel.name;
      const nextColor =
        fromLabel.color !== toLabel.color && liveLabel.color === fromLabel.color
          ? toLabel.color
          : liveLabel.color;
      if (nextName !== liveLabel.name || nextColor !== liveLabel.color) {
        pushOp({ op: 'defineLabel', label: { id, name: nextName, color: nextColor } });
      }
    }
  }

  const uncontestedPureDeleteIds = new Set<string>();
  for (const [id, fromEl] of Object.entries(from.elements)) {
    if (getElement(to.elements, id)) continue;
    const liveEl = getElement(current.elements, id);
    if (!liveEl || liveEl.type !== fromEl.type) continue;
    if (elementsMatch(projectElementToBoard(fromEl, from.elements, current), liveEl)) {
      uncontestedPureDeleteIds.add(id);
    }
  }

  // Phase 3 (Pass A): Delete same-ID elements whose `type` changed between `from` and `to`,
  // provided the element was not concurrently modified and no third-party element depends on it.
  for (const [id, fromEl] of Object.entries(from.elements)) {
    const toEl = getElement(to.elements, id);
    if (!toEl || fromEl.type === toEl.type) continue;
    const liveEl = getElement(current.elements, id);
    if (!liveEl || liveEl.type !== fromEl.type) continue;
    if (!elementsMatch(projectElementToBoard(fromEl, from.elements, current), liveEl)) continue;

    const blockedByThirdParty = Object.values(working.elements).some((other) => {
      if (other.id === id || uncontestedPureDeleteIds.has(other.id)) return false;
      if (
        other.type === 'connector' &&
        (other.fromId === id || other.toId === id) &&
        !getElement(to.elements, other.id)
      ) {
        return true;
      }
      if (
        fromEl.type === 'section' &&
        other.sectionId === id &&
        !getElement(to.elements, other.id)
      ) {
        return true;
      }
      return false;
    });
    if (!blockedByThirdParty && getElement(working.elements, id)) {
      pushOp({ op: 'delete', id });
    }
  }

  // Phase 4 (Pass B): Upsert restored elements and update surviving elements in `to` creation order.
  // Running updates BEFORE pure deletions repoints existing connectors and moves children out of
  // sections before Phase 5 deletes elements that were only present in `from`.
  for (const element of inCreationOrder(to.elements, Object.values(to.elements))) {
    const { id } = element;
    const old = getElement(from.elements, id);
    const liveBeforeBatch = getElement(current.elements, id);
    const liveWorking = getElement(working.elements, id);
    const liveProps = getBoardProperties(working);
    const liveLabels = new Map(getBoardLabels(working).map((label) => [label.id, label]));

    if (!old || old.type !== element.type) {
      if (liveWorking) continue;
      const restored = sanitizeRestoredElement(
        element,
        to.elements,
        working.elements,
        liveProps,
        liveLabels,
      );
      if (restored) pushOp({ op: 'upsert', element: restored });
      continue;
    }

    if (!liveBeforeBatch || liveBeforeBatch.type !== element.type) continue;

    if (!liveWorking) {
      // Only connectors cascade-deleted during Phase 3 same-ID type replacement can reach here.
      if (
        element.type === 'connector' &&
        old.type === 'connector' &&
        liveBeforeBatch.type === 'connector'
      ) {
        const projectedOld = projectElementToBoard(old, from.elements, current) as ConnectorElement;
        const merged = mergeCascadeDeletedConnector(old, element, liveBeforeBatch, projectedOld);
        const restored = sanitizeRestoredElement(
          merged,
          to.elements,
          working.elements,
          liveProps,
          liveLabels,
        );
        if (restored) pushOp({ op: 'upsert', element: restored });
      }
      continue;
    }

    if (liveWorking.type !== element.type) continue;
    if (old === element && liveWorking === liveBeforeBatch) continue;

    const projectedOld = projectElementToBoard(old, from.elements, current);
    const patch: ElementPatch = {};

    if (
      isCard(old) &&
      isCard(element) &&
      isCard(liveBeforeBatch) &&
      isCard(liveWorking) &&
      (old.properties !== element.properties ||
        liveWorking.properties !== liveBeforeBatch.properties)
    ) {
      const values: CardPropertiesPatch = {};
      for (const key of new Set([
        ...Object.keys(old.properties ?? {}),
        ...Object.keys(element.properties ?? {}),
      ])) {
        const oldVal = propertyValue(old, key);
        const toVal = propertyValue(element, key);
        if (deepEqual(oldVal, toVal) && deepEqual(propertyValue(liveWorking, key), toVal)) continue;
        if (
          !deepEqual(
            propertyValue(liveBeforeBatch, key),
            propertyValue(projectedOld as CardElement, key),
          )
        ) {
          continue;
        }
        if (deepEqual(propertyValue(liveWorking, key), toVal)) continue;
        const patchVal = toVal ?? null;
        if (!findPropertyValueProblem(liveProps, key, patchVal)) {
          values[key] = patchVal;
        }
      }
      if (Object.keys(values).length > 0) patch.properties = values;
    }

    if (
      isCard(old) &&
      isCard(element) &&
      isCard(liveBeforeBatch) &&
      isCard(liveWorking) &&
      !deepEqual(old.labelIds ?? [], element.labelIds ?? [])
    ) {
      const fromIds = old.labelIds ?? [];
      const toIds = element.labelIds ?? [];
      const liveIds = liveWorking.labelIds ?? [];
      const labelsUncontested = deepEqual(
        liveBeforeBatch.labelIds ?? [],
        (projectedOld as CardElement).labelIds ?? [],
      );

      if (labelsUncontested) {
        const desired = toIds.filter((key) => liveLabels.has(key));
        if (!deepEqual(liveIds, desired)) {
          patch.labelIds = desired;
        }
      } else {
        const fromSet = new Set(fromIds);
        const toSet = new Set(toIds);
        const liveSet = new Set(liveIds);
        const added = toIds.filter(
          (key) =>
            !fromSet.has(key) && !liveSet.has(key) && liveLabels.has(key) && toLabels.has(key),
        );
        const removed = fromIds.filter(
          (key) => !toSet.has(key) && liveSet.has(key) && liveLabels.has(key),
        );
        if (added.length > 0) patch.addLabelIds = added;
        if (removed.length > 0) patch.removeLabelIds = removed;
      }
    }

    for (const field of new Set([...Object.keys(old), ...Object.keys(element)])) {
      if (field === 'id' || field === 'type' || field === 'properties' || field === 'labelIds') {
        continue;
      }
      const oldVal = normalizeScalarField(old, field);
      const toVal = normalizeScalarField(element, field);
      if (deepEqual(oldVal, toVal)) continue;
      if (
        !deepEqual(
          normalizeScalarField(liveBeforeBatch, field),
          normalizeScalarField(projectedOld, field),
        )
      ) {
        continue;
      }
      if (deepEqual(normalizeScalarField(liveWorking, field), toVal)) continue;

      if (field === 'sectionId') {
        const desiredSectionId = resolveSurvivingSectionId(
          (toVal as string | null) ?? null,
          to.elements,
          working.elements,
          id,
        );
        if (!deepEqual(normalizeScalarField(liveWorking, 'sectionId'), desiredSectionId)) {
          patch.sectionId = desiredSectionId;
        }
        continue;
      }
      if (field === 'fromId' || field === 'toId') {
        const endpointId = toVal as string;
        if (!isValidConnectorEndpoint(working.elements, endpointId)) continue;
      }
      Object.assign(patch, { [field]: toVal });
    }

    // Pin dimensions when text/shape/fontSize changes so `fitToText` neither drifts uncontested
    // user dimensions nor overwrites a concurrent third-party resize.
    if (
      isBox(element) &&
      isBox(liveBeforeBatch) &&
      isBox(liveWorking) &&
      isBox(projectedOld) &&
      element.type !== 'section' &&
      (patch.text !== undefined || patch.shape !== undefined || patch.fontSize !== undefined)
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

    // Pin `zIndex` on section updates so `raiseAboveParentSection` cannot drift uncontested zIndex.
    if (
      element.type === 'section' &&
      Object.keys(patch).length > 0 &&
      patch.zIndex === undefined &&
      deepEqual(liveBeforeBatch.zIndex, projectedOld.zIndex)
    ) {
      patch.zIndex = element.zIndex;
    }

    if (Object.keys(patch).length > 0) {
      pushOp({ op: 'update', id, patch });
    }
  }

  // Phase 5 (Pass C): Delete uncontested elements present in `from` and absent in `to`,
  // keeping any node/section that a surviving element in `working` still depends on.
  const candidateDeleteIds = new Set(
    [...uncontestedPureDeleteIds].filter((id) => getElement(working.elements, id) !== undefined),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const element of Object.values(working.elements)) {
      if (candidateDeleteIds.has(element.id)) continue;
      if (element.type === 'connector') {
        if (candidateDeleteIds.has(element.fromId)) {
          candidateDeleteIds.delete(element.fromId);
          changed = true;
        }
        if (candidateDeleteIds.has(element.toId)) {
          candidateDeleteIds.delete(element.toId);
          changed = true;
        }
      }
      if (element.sectionId && candidateDeleteIds.has(element.sectionId)) {
        candidateDeleteIds.delete(element.sectionId);
        changed = true;
      }
    }
  }

  for (const id of candidateDeleteIds) {
    if (getElement(working.elements, id)) {
      pushOp({ op: 'delete', id });
    }
  }

  // Phase 6: Delete definitions removed in `to` that are untouched and unused in `working`.
  for (const [id, fromProp] of fromProps) {
    if (toProps.has(id)) continue;
    const liveProp = getBoardProperties(working).find((prop) => prop.id === id);
    if (!liveProp || liveProp.name !== fromProp.name || liveProp.type !== fromProp.type) continue;
    const stillUsed = Object.values(working.elements).some(
      (el) => isCard(el) && propertyValue(el, id) !== undefined,
    );
    if (!stillUsed) {
      pushOp({ op: 'deleteProperty', id });
    }
  }

  for (const [id, fromLabel] of fromLabels) {
    if (toLabels.has(id)) continue;
    const liveLabel = getBoardLabels(working).find((label) => label.id === id);
    if (!liveLabel || liveLabel.name !== fromLabel.name || liveLabel.color !== fromLabel.color) {
      continue;
    }
    const stillAttached = Object.values(working.elements).some(
      (el) => isCard(el) && (el.labelIds?.includes(id) ?? false),
    );
    if (!stillAttached) {
      pushOp({ op: 'deleteLabel', id });
    }
  }

  return operations;
}
