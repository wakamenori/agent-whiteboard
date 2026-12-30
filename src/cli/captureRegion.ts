import {
  bounds,
  elementsWorldBounds,
  getElement,
  resolveEdgeLabelRects,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
} from '../shared/index';
import { parseElementTarget, resolveElementTarget, type ElementTarget } from './elementTarget';
import { CliError, UsageError } from './errors';

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CaptureTarget =
  | { kind: 'all' }
  | { kind: 'section'; sectionId: string }
  | ElementTarget
  | { kind: 'rect'; rect: CaptureRect };

export interface CaptureOptions {
  target: CaptureTarget;
  padding?: number;
  width?: number;
  height?: number;
  scale: number;
  outPath?: string;
  chromePath?: string;
}

type RawFlagValues = Record<string, string | boolean | undefined>;

const DEFAULT_PADDING = 40;
const EMPTY_BOARD_RECT: CaptureRect = { x: -400, y: -300, width: 800, height: 600 };
const DEFAULT_MIN_VIEWPORT = 320;
const DEFAULT_MAX_VIEWPORT = 1440;
const MIN_VIEWPORT = 64;
const MAX_VIEWPORT = 4096;
const DEFAULT_SCALE = 2;
const MIN_SCALE = 0.5;
const MAX_SCALE = 3;

function readStringFlag(values: RawFlagValues, key: string): string | undefined {
  const value = values[key];
  return typeof value === 'string' ? value : undefined;
}

function readNonEmptyPathFlag(
  values: RawFlagValues,
  key: string,
  flag: string,
): string | undefined {
  const value = readStringFlag(values, key);
  if (value === undefined) return undefined;
  if (!value.trim()) throw new UsageError(`${flag} cannot be empty`);
  return value;
}

export function parseRectFlag(raw: string): CaptureRect {
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => part === '')) {
    throw new UsageError('--rect must be four comma-separated numbers: x,y,width,height');
  }
  const [x, y, width, height] = parts.map(Number);
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new UsageError('--rect requires finite numbers with width > 0 and height > 0');
  }
  return { x, y, width, height };
}

function parseNumberOption(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const value = trimmed === '' ? Number.NaN : Number(trimmed);
  if (!Number.isFinite(value)) throw new UsageError(`${name} must be a finite number`);
  return value;
}

function parseViewportDimension(raw: string | undefined, name: string): number | undefined {
  const value = parseNumberOption(raw, name);
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < MIN_VIEWPORT || value > MAX_VIEWPORT) {
    throw new UsageError(`${name} must be an integer between ${MIN_VIEWPORT} and ${MAX_VIEWPORT}`);
  }
  return value;
}

function parseTarget(values: RawFlagValues): CaptureTarget {
  const targets: CaptureTarget[] = [];
  const section = readStringFlag(values, 'section');
  if (section !== undefined) {
    if (!section.trim()) throw new UsageError('--section cannot be empty');
    targets.push({ kind: 'section', sectionId: section });
  }
  const target = parseElementTarget(values);
  if (target) targets.push(target);
  const rect = readStringFlag(values, 'rect');
  if (rect !== undefined) targets.push({ kind: 'rect', rect: parseRectFlag(rect) });
  if (targets.length > 1) {
    throw new UsageError('use at most one of --section, --ids, --rect, or --selected');
  }
  return targets[0] ?? { kind: 'all' };
}

export function parseCaptureOptions(values: RawFlagValues): CaptureOptions {
  const padding = parseNumberOption(readStringFlag(values, 'padding'), '--padding');
  if (padding !== undefined && padding < 0) {
    throw new UsageError('--padding must be >= 0');
  }
  const scale = parseNumberOption(readStringFlag(values, 'scale'), '--scale') ?? DEFAULT_SCALE;
  if (scale < MIN_SCALE || scale > MAX_SCALE) {
    throw new UsageError(`--scale must be between ${MIN_SCALE} and ${MAX_SCALE}`);
  }
  return {
    target: parseTarget(values),
    padding,
    width: parseViewportDimension(readStringFlag(values, 'width'), '--width'),
    height: parseViewportDimension(readStringFlag(values, 'height'), '--height'),
    scale,
    outPath: readNonEmptyPathFlag(values, 'out', '--out'),
    chromePath: readNonEmptyPathFlag(values, 'chrome-path', '--chrome-path'),
  };
}

function padRect(rect: CaptureRect, padding: number): CaptureRect {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: Math.max(1, rect.width) + padding * 2,
    height: Math.max(1, rect.height) + padding * 2,
  };
}

function collectSectionElements(elements: BoardElements, sectionId: string): BoardElement[] {
  const section = getElement(elements, sectionId);
  if (!section || section.type !== 'section') {
    throw new CliError(`section "${sectionId}" was not found on this board`);
  }
  const items: BoardElement[] = [section];
  for (const el of Object.values(elements)) {
    if (el.sectionId === sectionId) items.push(el);
  }
  return items;
}

function resolveItemsBounds(
  elements: BoardElements,
  items: readonly BoardElement[],
): CaptureRect | undefined {
  const base = elementsWorldBounds(elements, items);
  if (!base) return undefined;
  const labeledIds = items
    .filter((el) => el.type === 'connector' && Boolean(el.label))
    .map((el) => el.id);
  if (labeledIds.length === 0) return base;

  const labelRects = resolveEdgeLabelRects(elements);
  const rects: CaptureRect[] = [base];
  for (const id of labeledIds) {
    const rect = labelRects[id];
    if (rect) rects.push(rect);
  }
  return bounds(rects);
}

export function resolveCaptureRegion(
  board: BoardDocument,
  selectedIds: string[],
  target: CaptureTarget,
  padding?: number,
): CaptureRect {
  const effectivePadding = padding ?? DEFAULT_PADDING;
  switch (target.kind) {
    case 'rect':
      return padRect(target.rect, padding ?? 0);
    case 'section': {
      const region = resolveItemsBounds(
        board.elements,
        collectSectionElements(board.elements, target.sectionId),
      );
      return region ? padRect(region, effectivePadding) : EMPTY_BOARD_RECT;
    }
    case 'ids':
    case 'selected': {
      const items = resolveElementTarget(board.elements, selectedIds, target);
      const region = resolveItemsBounds(board.elements, items);
      if (!region)
        throw new CliError(
          target.kind === 'selected'
            ? 'current selection has no visible elements'
            : 'selected ids did not resolve to any visible elements',
        );
      return padRect(region, effectivePadding);
    }
    case 'all': {
      const region = resolveItemsBounds(board.elements, Object.values(board.elements));
      return region ? padRect(region, effectivePadding) : EMPTY_BOARD_RECT;
    }
  }
}

function clampViewport(value: number): number {
  return Math.max(MIN_VIEWPORT, Math.min(MAX_VIEWPORT, Math.round(value)));
}

export function computeCaptureViewport(
  region: CaptureRect,
  width?: number,
  height?: number,
): { width: number; height: number } {
  if (width !== undefined && height !== undefined) return { width, height };
  if (width !== undefined) {
    return { width, height: clampViewport((width * region.height) / region.width) };
  }
  if (height !== undefined) {
    return { width: clampViewport((height * region.width) / region.height), height };
  }
  const longest = Math.max(region.width, region.height);
  const zoom =
    longest > DEFAULT_MAX_VIEWPORT
      ? DEFAULT_MAX_VIEWPORT / longest
      : longest < DEFAULT_MIN_VIEWPORT
        ? Math.min(2, DEFAULT_MIN_VIEWPORT / longest)
        : 1;
  return {
    width: clampViewport(region.width * zoom),
    height: clampViewport(region.height * zoom),
  };
}

export function buildCaptureUrl(boardUrl: string, region: CaptureRect): string {
  const params = new URLSearchParams({
    capture: '1',
    x: String(region.x),
    y: String(region.y),
    w: String(region.width),
    h: String(region.height),
  });
  return `${boardUrl}?${params.toString()}`;
}
