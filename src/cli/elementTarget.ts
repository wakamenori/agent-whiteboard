import { getElement, type BoardElement, type BoardElements } from '../shared/index';
import { CliError, UsageError } from './errors';

export type ElementTarget = { kind: 'ids'; ids: string[] } | { kind: 'selected' };

export function parseElementTarget(
  values: Record<string, string | boolean | undefined>,
): ElementTarget | undefined {
  if (typeof values.ids !== 'string') return values.selected ? { kind: 'selected' } : undefined;
  if (values.selected) throw new UsageError('use at most one of --ids or --selected');
  const ids = values.ids
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!ids.length) throw new UsageError('--ids must contain at least one element id');
  return { kind: 'ids', ids: [...new Set(ids)] };
}

export function resolveElementTarget(
  elements: BoardElements,
  selectedIds: string[],
  target: ElementTarget,
): BoardElement[] {
  const ids = target.kind === 'ids' ? target.ids : selectedIds;
  if (!ids.length) throw new CliError('no elements are currently selected on this board');
  const found: BoardElement[] = [];
  const missingIds: string[] = [];
  for (const id of ids) {
    const element = getElement(elements, id);
    if (element) found.push(element);
    else missingIds.push(id);
  }
  if (missingIds.length) {
    throw new CliError(`element "${missingIds[0]}" was not found on this board`, { missingIds });
  }
  return found;
}
