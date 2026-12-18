import {
  getElement,
  isRichTextElement,
  normalizeRichText,
  richTextEqual,
  type BoardDocument,
  type BoardOperation,
  type RichText,
} from '../../../shared';

export type EditingSurface = 'canvas' | 'table';

export interface ActiveEditingState {
  readonly status: 'active';
  readonly elementId: string;
  readonly surface: EditingSurface;
  readonly startText: RichText;
  readonly draftText: RichText;
  readonly remoteConflictText?: RichText;
  readonly deletedRemotely?: boolean;
  readonly saveError?: string;
}

export interface CommittingEditingState {
  readonly status: 'committing';
  readonly elementId: string;
  readonly surface: EditingSurface;
  readonly startText: RichText;
  readonly draftText: RichText;
  readonly submittedText: RichText;
}

export type EditingSessionState =
  | { readonly status: 'idle' }
  | ActiveEditingState
  | CommittingEditingState;

const IDLE_STATE: EditingSessionState = { status: 'idle' };

export function createEditingState(): EditingSessionState {
  return IDLE_STATE;
}

export function beginEditing(
  elementId: string,
  surface: EditingSurface,
  text: RichText,
): ActiveEditingState {
  const normalized = normalizeRichText(text);
  return {
    status: 'active',
    elementId,
    surface,
    startText: normalized,
    draftText: normalized,
  };
}

export function updateEditingDraft(
  state: EditingSessionState,
  draftText: RichText,
): EditingSessionState {
  if (state.status !== 'active') return state;
  const normalized = normalizeRichText(draftText);
  if (richTextEqual(state.draftText, normalized)) return state;
  return { ...state, draftText: normalized };
}

export function hasEditingRecoveryNotice(state: EditingSessionState): boolean {
  return (
    state.status === 'active' &&
    Boolean(state.deletedRemotely || state.remoteConflictText !== undefined || state.saveError)
  );
}

function buildActive(
  state: ActiveEditingState,
  extra?: { remoteConflictText?: RichText; deletedRemotely?: true },
): ActiveEditingState {
  return {
    status: 'active',
    elementId: state.elementId,
    surface: state.surface,
    startText: state.startText,
    draftText: state.draftText,
    ...(extra?.remoteConflictText !== undefined
      ? { remoteConflictText: extra.remoteConflictText }
      : {}),
    ...(extra?.deletedRemotely ? { deletedRemotely: true } : {}),
    ...(state.saveError !== undefined ? { saveError: state.saveError } : {}),
  };
}

export function reconcileEditingWithBoard(
  state: EditingSessionState,
  board: BoardDocument | undefined,
): EditingSessionState {
  if (!board || state.status !== 'active') return state;
  const element = getElement(board.elements, state.elementId);
  if (!element || !isRichTextElement(element)) {
    return state.deletedRemotely && state.remoteConflictText === undefined
      ? state
      : buildActive(state, { deletedRemotely: true });
  }
  const latestText = normalizeRichText(element.text);
  if (richTextEqual(latestText, state.startText)) {
    return state.remoteConflictText === undefined && !state.deletedRemotely
      ? state
      : buildActive(state);
  }
  const unchangedConflict =
    !state.deletedRemotely &&
    state.remoteConflictText !== undefined &&
    richTextEqual(state.remoteConflictText, latestText);
  return unchangedConflict ? state : buildActive(state, { remoteConflictText: latestText });
}

export function prepareEditingCommit(state: EditingSessionState): {
  state: EditingSessionState;
  operation: BoardOperation | null;
} {
  if (state.status !== 'active' || state.deletedRemotely) {
    return { state, operation: null };
  }
  const normalized = normalizeRichText(state.draftText);
  if (richTextEqual(state.startText, normalized) && state.remoteConflictText === undefined) {
    return { state: IDLE_STATE, operation: null };
  }
  return {
    state: {
      status: 'committing',
      elementId: state.elementId,
      surface: state.surface,
      startText: state.startText,
      draftText: normalized,
      submittedText: normalized,
    },
    operation: {
      op: 'update',
      id: state.elementId,
      patch: { text: normalized },
    },
  };
}

export function settleEditingCommitSuccess(state: EditingSessionState): EditingSessionState {
  return state.status === 'committing' ? IDLE_STATE : state;
}

export function settleEditingCommitFailure(
  state: EditingSessionState,
  latestBoard: BoardDocument | undefined,
  errorMessage: string,
): EditingSessionState {
  if (state.status !== 'committing') return state;
  const restored: ActiveEditingState = {
    status: 'active',
    elementId: state.elementId,
    surface: state.surface,
    startText: state.startText,
    draftText: state.draftText,
    saveError: errorMessage,
  };
  return reconcileEditingWithBoard(restored, latestBoard);
}

export function acceptRemoteEditingText(state: EditingSessionState): EditingSessionState {
  if (state.status !== 'active' || state.remoteConflictText === undefined) return state;
  const accepted = normalizeRichText(state.remoteConflictText);
  return {
    status: 'active',
    elementId: state.elementId,
    surface: state.surface,
    startText: accepted,
    draftText: accepted,
  };
}

export function cancelEditing(): EditingSessionState {
  return IDLE_STATE;
}
