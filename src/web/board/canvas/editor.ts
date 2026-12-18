import { createMemo, createSignal, flush } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isCard,
  type BoardElement,
  type BoardOperation,
  type CardElement,
  type Point,
  type ShapeKind,
} from '../../../shared';
import { content } from './actions';
import { planQuick, shouldCommitQuick, type QuickRequest, type Side } from './quick';
import type { CanvasProps } from './state';

type Draft =
  | { type: 'existing'; item: BoardElement }
  | { type: 'next'; item: CardElement; request: QuickRequest };

export function quickRequest(origin: CardElement, side: Side, at?: Point): QuickRequest {
  return {
    originId: origin.id,
    side,
    id: origin.type + '_' + nanoid(10),
    lineId: 'connector_' + nanoid(10),
    at,
  };
}

function existingChange(
  item: BoardElement,
  live: BoardElement | undefined,
  value: string,
): BoardOperation[] | undefined {
  if (!live || live.type !== item.type) return;
  if (content(item) === value || content(live) === value) return [];
  if (content(live) !== content(item)) return;
  const field = item.type === 'section' ? 'title' : item.type === 'connector' ? 'label' : 'text';
  return [{ op: 'update', id: item.id, patch: { [field]: value } }];
}

export function createEditor(props: CanvasProps) {
  const [draft, setDraft] = createSignal<Draft>();
  const [pendingText, setPendingText] = createSignal('');
  const [hint, setHint] = createSignal(true);
  const elements = () => props.board().elements;
  const editing = () => draft()?.item;
  function setEditing(item?: BoardElement) {
    setDraft(item ? { type: 'existing', item } : undefined);
  }
  const next = createMemo(() => {
    const active = draft();
    if (active?.type === 'next') return planQuick(elements(), active.request, pendingText());
    return;
  });
  function beginQuick(request: QuickRequest) {
    const plan = planQuick(elements(), request, '');
    if (!plan) return;
    setHint(false);
    setPendingText('');
    setDraft({ type: 'next', item: plan.box, request });
    props.viewport.reveal(plan.box);
  }
  function pickShape(shape: ShapeKind) {
    const active = draft();
    if (active?.type === 'next') setDraft({ ...active, request: { ...active.request, shape } });
  }
  function editOperations(active: Draft, value: string) {
    return active.type === 'next'
      ? planQuick(elements(), active.request, value)?.operations
      : existingChange(active.item, getElement(elements(), active.item.id), value);
  }
  function finish(value?: string, advance = false) {
    const active = draft();
    if (!active) return;
    const { item } = active;
    if (
      value === undefined ||
      (active.type === 'next' && !shouldCommitQuick(active.request, value))
    ) {
      if (!advance) setDraft(undefined);
      return;
    }
    const ops = editOperations(active, value);
    setDraft(undefined);
    setHint(false);
    flush();
    if (!ops || (ops.length && !props.session.commit(ops))) {
      props.recover(value);
      return;
    }
    if (active.type === 'next') props.session.select([item.id]);
    const saved = getElement(elements(), item.id);
    if (advance && saved && isCard(saved)) beginQuick(quickRequest(saved, 'e'));
  }
  return { editing, setEditing, draft, hint, next, setPendingText, beginQuick, pickShape, finish };
}
