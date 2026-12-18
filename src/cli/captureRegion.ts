import {
  getElement,
  isBox,
  type BoardDocument,
  type BoardElements,
  type BoxElement,
} from '../shared/index';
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
  | { kind: 'ids'; ids: string[] }
  | { kind: 'selected' }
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

export function parseIdsFlag(raw: string): string[] {
  const ids = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (ids.length === 0) throw new UsageError('--ids must contain at least one element id');
  return [...new Set(ids)];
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
  const ids = readStringFlag(values, 'ids');
  if (ids !== undefined) targets.push({ kind: 'ids', ids: parseIdsFlag(ids) });
  const rect = readStringFlag(values, 'rect');
  if (rect !== undefined) targets.push({ kind: 'rect', rect: parseRectFlag(rect) });
  if (values.selected === true) targets.push({ kind: 'selected' });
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
    width: rect.width + padding * 2,
    height: rect.height + padding * 2,
  };
}

function unionBoxes(boxes: BoxElement[]): CaptureRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    if (box.x < minX) minX = box.x;
    if (box.y < minY) minY = box.y;
    if (box.x + box.width > maxX) maxX = box.x + box.width;
    if (box.y + box.height > maxY) maxY = box.y + box.height;
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function collectBoxesForIds(elements: BoardElements, ids: string[]): BoxElement[] {
  const boxes = new Map<string, BoxElement>();
  for (const id of ids) {
    const el = getElement(elements, id);
    if (!el) throw new CliError(`element "${id}" was not found on this board`);
    if (isBox(el)) {
      boxes.set(el.id, el);
      continue;
    }
    const from = getElement(elements, el.fromId);
    const to = getElement(elements, el.toId);
    if (from && isBox(from)) boxes.set(from.id, from);
    if (to && isBox(to)) boxes.set(to.id, to);
  }
  return [...boxes.values()];
}

function collectSectionBoxes(elements: BoardElements, sectionId: string): BoxElement[] {
  const section = getElement(elements, sectionId);
  if (!section || section.type !== 'section') {
    throw new CliError(`section "${sectionId}" was not found on this board`);
  }
  const boxes: BoxElement[] = [section];
  for (const el of Object.values(elements)) {
    if (isBox(el) && el.sectionId === sectionId) boxes.push(el);
  }
  return boxes;
}

function resolveIdsRegion(
  elements: BoardElements,
  ids: string[],
  padding: number,
  emptyMessage: string,
): CaptureRect {
  const boxes = collectBoxesForIds(elements, ids);
  if (boxes.length === 0) throw new CliError(emptyMessage);
  return padRect(unionBoxes(boxes), padding);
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
    case 'section':
      return padRect(
        unionBoxes(collectSectionBoxes(board.elements, target.sectionId)),
        effectivePadding,
      );
    case 'ids':
      return resolveIdsRegion(
        board.elements,
        target.ids,
        effectivePadding,
        'selected ids did not resolve to any visible boxes',
      );
    case 'selected':
      if (selectedIds.length === 0) {
        throw new CliError('no elements are currently selected on this board');
      }
      return resolveIdsRegion(
        board.elements,
        selectedIds,
        effectivePadding,
        'current selection has no visible boxes',
      );
    case 'all': {
      const allBoxes = Object.values(board.elements).filter(isBox);
      return allBoxes.length === 0
        ? EMPTY_BOARD_RECT
        : padRect(unionBoxes(allBoxes), effectivePadding);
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
