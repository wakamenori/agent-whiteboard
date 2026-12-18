import type { PropertyPatchValue, PropertyType } from '../../../shared';

export function parsePropertyInput(
  type: PropertyType,
  raw: string,
): { ok: true; value: PropertyPatchValue } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (type === 'text') return { ok: true, value: raw };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    return { ok: false, error: 'Enter a finite number' };
  }
  return { ok: true, value };
}
