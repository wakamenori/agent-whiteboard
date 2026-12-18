import { getBoardRevision, getElement, type BoardDocument } from '../../../shared';
import { deepEqual } from './undo';

export interface ExternalTouch {
  readonly existedBefore: boolean;
  readonly exists: boolean;
}

/** `undefined` while the WS stream is not a trustworthy baseline (before resync). */
export type ExternalChanges = ReadonlyMap<string, ExternalTouch> | undefined;

export interface ExternalChangeSummary {
  readonly ids: string[];
  readonly deleted: number;
}

interface ExternalTracking {
  readonly external: ExternalChanges;
}

function recordElementDelta(
  changes: ReadonlyMap<string, ExternalTouch>,
  before: BoardDocument,
  after: BoardDocument,
): ReadonlyMap<string, ExternalTouch> {
  let next: Map<string, ExternalTouch> | undefined;
  const ids = new Set([...Object.keys(before.elements), ...Object.keys(after.elements)]);
  for (const id of ids) {
    const prev = getElement(before.elements, id);
    const cur = getElement(after.elements, id);
    if (deepEqual(prev, cur)) continue;
    next ??= new Map(changes);
    const existedBefore = changes.get(id)?.existedBefore ?? prev !== undefined;
    next.set(id, { existedBefore, exists: cur !== undefined });
  }
  return next ?? changes;
}

export function newerThan(
  candidate: BoardDocument | undefined,
  known: BoardDocument | undefined,
): BoardDocument | undefined {
  return candidate && known && getBoardRevision(candidate) > getBoardRevision(known)
    ? candidate
    : undefined;
}

export function noteExternal<S extends ExternalTracking>(
  state: S,
  before: BoardDocument | undefined,
  after: BoardDocument | undefined,
): S {
  if (!state.external || !before || !after || before.elements === after.elements) return state;
  const external = recordElementDelta(state.external, before, after);
  return external === state.external ? state : { ...state, external };
}

export function discardExternal<S extends ExternalTracking>(state: S): S {
  return state.external?.size ? { ...state, external: new Map() } : state;
}

export function suspendExternal<S extends ExternalTracking>(state: S): S {
  return state.external ? { ...state, external: undefined } : state;
}

export function resumeExternal<S extends ExternalTracking & { readonly online: boolean }>(
  state: S,
): S {
  return state.external || !state.online ? state : { ...state, external: new Map() };
}

export function summarizeExternalChanges(state: {
  readonly displayed?: BoardDocument;
  readonly external: ExternalChanges;
}): ExternalChangeSummary | undefined {
  const shown = state.displayed?.elements;
  if (!shown || !state.external) return undefined;
  const ids: string[] = [];
  let deleted = 0;
  for (const [id, touch] of state.external) {
    if (touch.exists && getElement(shown, id)) ids.push(id);
    else if (touch.existedBefore && !touch.exists) deleted += 1;
  }
  return ids.length > 0 || deleted > 0 ? { ids, deleted } : undefined;
}
