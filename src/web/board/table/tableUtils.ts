import {
  getSectionTitle,
  plainText,
  propertyValue,
  type BoardElements,
  type CardElement,
  type LabelDefinition,
  type PropertyDefinition,
} from '../../../shared';

export type SortKey = 'text' | 'section' | 'labels' | `prop:${string}`;
export type CardSort = { key: SortKey; direction: 'asc' | 'desc' };
export type LabelFilter = string[] | 'unlabeled';

export function filterCardsByLabels(cards: CardElement[], filter: LabelFilter) {
  if (filter === 'unlabeled') return cards.filter((card) => !card.labelIds?.length);
  if (!filter.length) return cards;
  const selected = new Set(filter);
  return cards.filter((card) => card.labelIds?.some((id) => selected.has(id)));
}

export function sortCards(
  cards: CardElement[],
  elements: BoardElements,
  definitions: PropertyDefinition[],
  sort: CardSort | null,
  labels: LabelDefinition[] = [],
) {
  const ordered = [...cards].sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
  if (!sort) return ordered;
  const { key, direction } = sort;
  const property = definitions.find((p) => 'prop:' + p.id === key);
  const labelNames = new Map<string, string>();
  if (key === 'labels') {
    const names = new Map(labels.map((label) => [label.id, label.name]));
    for (const card of cards) {
      if (card.labelIds?.length)
        labelNames.set(card.id, card.labelIds.map((id) => names.get(id)).join(', '));
    }
  }
  const value = (card: CardElement) => {
    if (key === 'text') return plainText(card.text);
    if (key === 'section') return getSectionTitle(card, elements);
    if (key === 'labels') return labelNames.get(card.id);
    return property && propertyValue(card, property.id);
  };
  return ordered.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    const emptyLeft = left === undefined || left === '';
    const emptyRight = right === undefined || right === '';
    if (emptyLeft || emptyRight) return Number(emptyLeft) - Number(emptyRight);
    const diff =
      property?.type === 'number'
        ? Number(left) - Number(right)
        : String(left).localeCompare(String(right), undefined, {
            numeric: true,
            sensitivity: 'base',
          });
    return direction === 'asc' ? diff : -diff;
  });
}
