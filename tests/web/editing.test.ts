import { describe, expect, it } from 'vitest';
import { applyOperations, createBoardDocument, type RichText } from '../../src/shared';
import {
  acceptRemoteEditingText,
  beginEditing,
  cancelEditing,
  createEditingState,
  prepareEditingCommit,
  reconcileEditingWithBoard,
  settleEditingCommitFailure,
  settleEditingCommitSuccess,
  updateEditingDraft,
} from '../../src/web/board/state/editing';

describe('board editing session state machine', () => {
  const baseBoard = applyOperations(createBoardDocument({ title: 'Edit Test' }), [
    { op: 'upsert', element: { id: 'c1', type: 'sticky', text: 'Initial', color: 'yellow' } },
  ]).board;

  it('starts idle and commits changed rich text cleanly through committing -> idle', () => {
    expect(createEditingState()).toEqual({ status: 'idle' });

    const active = beginEditing('c1', 'canvas', 'Initial');
    expect(active).toEqual({
      status: 'active',
      elementId: 'c1',
      surface: 'canvas',
      startText: 'Initial',
      draftText: 'Initial',
    });

    const formatted: RichText = [{ runs: [{ text: 'Updated', bold: true }] }];
    const edited = updateEditingDraft(active, formatted);
    expect(edited).toMatchObject({ status: 'active', draftText: formatted });

    const prepared = prepareEditingCommit(edited);
    expect(prepared.operation).toEqual({
      op: 'update',
      id: 'c1',
      patch: { text: formatted },
    });
    expect(prepared.state).toEqual({
      status: 'committing',
      elementId: 'c1',
      surface: 'canvas',
      startText: 'Initial',
      draftText: formatted,
      submittedText: formatted,
    });

    expect(settleEditingCommitSuccess(prepared.state)).toEqual({ status: 'idle' });
  });

  it('returns idle with no operation when committing an unchanged draft without conflict', () => {
    const active = beginEditing('c1', 'table', 'Initial');
    const same = updateEditingDraft(active, [{ runs: ['Initial'] }]);
    const prepared = prepareEditingCommit(same);
    expect(prepared.operation).toBeNull();
    expect(prepared.state).toEqual({ status: 'idle' });
  });

  it('ignores concurrent non-text remote updates without marking a conflict', () => {
    const active = updateEditingDraft(beginEditing('c1', 'canvas', 'Initial'), 'Local draft');
    const recolored = applyOperations(baseBoard, [
      { op: 'update', id: 'c1', patch: { color: 'blue', x: 300, y: 120 } },
    ]).board;

    const reconciled = reconcileEditingWithBoard(active, recolored);
    expect(reconciled).toBe(active);
    expect(reconciled).toMatchObject({
      status: 'active',
      draftText: 'Local draft',
    });
  });

  it('detects concurrent remote text edits while preserving the local draft and supports overwrite or accept', () => {
    const active = updateEditingDraft(beginEditing('c1', 'canvas', 'Initial'), 'My draft');
    const remoteUpdated = applyOperations(baseBoard, [
      { op: 'update', id: 'c1', patch: { text: 'Agent text' } },
    ]).board;

    const conflicted = reconcileEditingWithBoard(active, remoteUpdated);
    expect(conflicted).toMatchObject({
      status: 'active',
      startText: 'Initial',
      draftText: 'My draft',
      remoteConflictText: 'Agent text',
    });

    // Keep mine (even if local draft matched startText) still emits overwrite op
    const untouchedConflicted = reconcileEditingWithBoard(
      beginEditing('c1', 'canvas', 'Initial'),
      remoteUpdated,
    );
    const keepMine = prepareEditingCommit(untouchedConflicted);
    expect(keepMine.operation).toEqual({
      op: 'update',
      id: 'c1',
      patch: { text: 'Initial' },
    });

    // Accept remote replaces both startText and draftText and clears conflict
    const accepted = acceptRemoteEditingText(conflicted);
    expect(accepted).toEqual({
      status: 'active',
      elementId: 'c1',
      surface: 'canvas',
      startText: 'Agent text',
      draftText: 'Agent text',
    });
  });

  it('preserves draft for recovery when target element is deleted remotely and never auto-resurrects', () => {
    const active = updateEditingDraft(beginEditing('c1', 'canvas', 'Initial'), 'Unsaved notes');
    const deletedBoard = applyOperations(baseBoard, [{ op: 'delete', id: 'c1' }]).board;

    const deleted = reconcileEditingWithBoard(active, deletedBoard);
    expect(deleted).toMatchObject({
      status: 'active',
      draftText: 'Unsaved notes',
      deletedRemotely: true,
    });

    const prepared = prepareEditingCommit(deleted);
    expect(prepared.operation).toBeNull();
    expect(prepared.state).toBe(deleted);
  });

  it('restores active draft with error and reconciles latest board when HTTP save fails', () => {
    const active = updateEditingDraft(beginEditing('c1', 'table', 'Initial'), 'Important draft');
    const { state: committing } = prepareEditingCommit(active);
    const remoteChanged = applyOperations(baseBoard, [
      { op: 'update', id: 'c1', patch: { text: 'Server won' } },
    ]).board;

    const recovered = settleEditingCommitFailure(committing, remoteChanged, 'Network error');
    expect(recovered).toEqual({
      status: 'active',
      elementId: 'c1',
      surface: 'table',
      startText: 'Initial',
      draftText: 'Important draft',
      remoteConflictText: 'Server won',
      saveError: 'Network error',
    });

    const deletedBoard = applyOperations(baseBoard, [{ op: 'delete', id: 'c1' }]).board;
    const deletedRecovered = settleEditingCommitFailure(committing, deletedBoard, 'Not found');
    expect(deletedRecovered).toEqual({
      status: 'active',
      elementId: 'c1',
      surface: 'table',
      startText: 'Initial',
      draftText: 'Important draft',
      deletedRemotely: true,
      saveError: 'Not found',
    });
  });

  it('cancels back to idle', () => {
    expect(cancelEditing()).toEqual({ status: 'idle' });
  });
});
