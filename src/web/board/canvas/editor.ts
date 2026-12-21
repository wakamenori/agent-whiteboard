import { createMemo, createSignal } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isCard,
  plainText,
  richTextEqual,
  type AnchorSide,
  type BoardDocument,
  type BoardOperation,
  type CardElement,
  type Point,
  type RichText,
  type ShapeKind,
} from '../../../shared';
import { planQuick, shouldCommitQuick, type QuickRequest } from './quick';
import type { Viewport } from './viewport';

export interface QuickEditorProps {
  board: () => BoardDocument;
  session: { commit(operations: BoardOperation[]): boolean; select(ids: string[]): void };
  viewport: Pick<Viewport, 'view' | 'reveal'>;
  recover: (value: string) => void;
}

type Draft = { request: QuickRequest; item: CardElement; text: RichText };

export function quickRequest(origin: CardElement, side: AnchorSide, at?: Point): QuickRequest {
  return {
    originId: origin.id,
    side,
    id: origin.type + '_' + nanoid(10),
    lineId: 'connector_' + nanoid(10),
    at,
  };
}

export function createQuickEditor(props: QuickEditorProps) {
  const elements = () => props.board().elements;
  const [draft, setDraft] = createSignal<Draft>();
  const next = createMemo(() => {
    const active = draft();
    return active && planQuick(elements(), active.request, active.text);
  });

  function beginQuick(request: QuickRequest) {
    const plan = planQuick(elements(), request, '');
    if (!plan) return;
    setDraft({ request, item: plan.box, text: '' });
    props.viewport.reveal(plan.box);
  }

  function finishQuick(advance = false): boolean {
    const active = draft();
    if (!active) return false;
    if (!shouldCommitQuick(active.request, active.text)) {
      if (!advance) setDraft(undefined);
      return false;
    }
    setDraft(undefined);
    const plan = planQuick(elements(), active.request, active.text);
    if (!plan || !props.session.commit(plan.operations)) {
      const value = plainText(active.text);
      if (value.trim()) props.recover(value);
      return false;
    }
    props.session.select([plan.box.id]);
    return true;
  }

  return {
    beginQuick,
    finishQuick,
    next,
    quickEditing: () => next()?.box ?? draft()?.item,
    quickView: props.viewport.view,
    setQuickText(text: RichText) {
      setDraft((active) =>
        active && !richTextEqual(active.text, text) ? { ...active, text } : active,
      );
    },
    cancelQuick: () => setDraft(undefined),
    pickShape(shape: ShapeKind) {
      setDraft((active) => active && { ...active, request: { ...active.request, shape } });
    },
    continueFrom(id: string) {
      const origin = getElement(elements(), id);
      if (origin && isCard(origin)) beginQuick(quickRequest(origin, 'right'));
    },
  };
}

export type QuickEditor = ReturnType<typeof createQuickEditor>;
