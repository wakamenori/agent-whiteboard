import {
  getElement, type BoardElements, type CardElement, type PropertyDefinition, type PropertyPatchValue, type PropertyType,
} from '../shared';

export type SortKey = 'text' | 'section' | `prop:${string}`;
export type CardSort = { key: SortKey; direction: 'asc' | 'desc' };

export function parsePropertyInput(type: PropertyType, raw: string):
  { ok: true; value: PropertyPatchValue } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (type === 'text') return { ok: true, value: raw };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    return { ok: false, error: 'Enter a finite number' };
  }
  return { ok: true, value };
}

export function sectionTitle(card: CardElement, elements: BoardElements) {
  const section = card.sectionId && getElement(elements, card.sectionId);
  return section && section.type === 'section' ? section.title : undefined;
}

export function propertyValue(card: CardElement, id: string) {
  return card.properties && Object.hasOwn(card.properties, id) ? card.properties[id] : undefined;
}

export function sortCards(cards: CardElement[], elements: BoardElements, definitions: PropertyDefinition[], sort: CardSort | null) {
  const ordered = [...cards].sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
  if (!sort) return ordered;
  const { key, direction } = sort;
  const property = definitions.find(p => 'prop:' + p.id === key);
  const value = (card: CardElement) => {
    if (key === 'text') return card.text;
    if (key === 'section') return sectionTitle(card, elements);
    return property && propertyValue(card, property.id);
  };
  return ordered.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    const emptyLeft = left === undefined || left === '';
    const emptyRight = right === undefined || right === '';
    if (emptyLeft || emptyRight) return Number(emptyLeft) - Number(emptyRight);
    const diff = property?.type === 'number'
      ? Number(left) - Number(right)
      : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' });
    return direction === 'asc' ? diff : -diff;
  });
}
