import { plainText, type RichText } from './richText';
import {
  getBoardLabels,
  getElement,
  isCard,
  isRichTextElement,
  type BoardDocument,
  type BoxElement,
  type FontSize,
  type LabelDefinition,
  type ShapeKind,
} from './schema';

export interface Size {
  width: number;
  height: number;
}

/** Type metrics the size estimates assume. Render with the same values or text will not fit its box. */
export const LINE_HEIGHT = 1.5;
export const BODY_FONT_PX = 16;
export const LABEL_FONT_PX = 14;
export const CARD_FONT_PX: Record<FontSize, number> = { sm: 13, md: 16, lg: 20, xl: 28 };
export const TEXT_FONT_PX: Record<FontSize, number> = { sm: 14, md: 18, lg: 24, xl: 36 };

export function resolveFontPx(type: 'sticky' | 'shape' | 'text', fontSize?: FontSize): number {
  const token = fontSize ?? 'md';
  return type === 'text' ? TEXT_FONT_PX[token] : CARD_FONT_PX[token];
}

/** Space a section reserves around its children. The top inset leaves room for the title. */
export const SECTION_PADDING = 24;
export const SECTION_HEADER_HEIGHT = 56;

const SECTION_DEFAULT_SIZE: Size = { width: 480, height: 320 };

interface BoxMetrics {
  fontPx: number;
  padding: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
}

const STICKY_METRICS: BoxMetrics = {
  fontPx: BODY_FONT_PX,
  padding: 16,
  minWidth: 160,
  minHeight: 120,
  maxWidth: 280,
};
const SHAPE_METRICS: BoxMetrics = {
  fontPx: BODY_FONT_PX,
  padding: 16,
  minWidth: 140,
  minHeight: 64,
  maxWidth: 280,
};

/** How much larger than its text area a shape must be for the text to stay inside the outline. */
export const SHAPE_INSCRIBE_FACTOR: Record<ShapeKind, number> = {
  rectangle: 1,
  rounded: 1,
  ellipse: Math.SQRT2,
  diamond: 2,
};

const COMBINING_MARK = /^\p{M}$/u;
// Half-width katakana (U+FF61-FF9F) is deliberately outside these ranges.
const FULL_WIDTH =
  /[\u1100-\u115F\u2190-\u27BF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F000}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;

const UPPER_ASCII = /^[A-Z]$/;
const KINSOKU_NO_START = /^[」』）】〉》〕］｝、。，．・：；！？ー]$/;
const KINSOKU_NO_END = /^[「『（【〈《〔［｛]$/;

/** Full-width characters take one em, uppercase Latin slightly wider than narrow lowercase. */
const FULL_WIDTH_EM = 1.1;
const UPPER_ASCII_EM = 0.65;
const NARROW_EM = FULL_WIDTH_EM / 2;

/** Metrics mirroring `.card-labels` and `.label-pill` in `styles.css`. */
const LABEL_BLOCK_PADDING_TOP = 8;
const LABEL_BLOCK_PADDING_X = 24;
const LABEL_BLOCK_GAP = 4;
const LABEL_MIN_LINE_WIDTH = 40;
const LABEL_PILL_FONT_PX = 11;
const LABEL_PILL_ROW_HEIGHT = 22;
const LABEL_PILL_CHROME_X = 28;

function isZeroWidthCodePoint(char: string): boolean {
  const code = char.codePointAt(0);
  if (code === undefined) return false;
  if ((code >= 0x200b && code <= 0x200d) || code === 0x2060 || (code >= 0xfe00 && code <= 0xfe0f)) {
    return true;
  }
  return COMBINING_MARK.test(char);
}

function measureEm(text: string): number {
  let em = 0;
  for (const char of text) {
    if (isZeroWidthCodePoint(char)) continue;
    if (FULL_WIDTH.test(char)) em += FULL_WIDTH_EM;
    else if (UPPER_ASCII.test(char)) em += UPPER_ASCII_EM;
    else em += NARROW_EM;
  }
  return em;
}

/** Splits into units that must not be broken: whitespace runs, kinsoku-bound full-width characters, and words. */
function tokenize(line: string): string[] {
  const raw: string[] = [];
  let word = '';
  let space = '';
  const flush = () => {
    if (word) raw.push(word);
    if (space) raw.push(space);
    word = '';
    space = '';
  };
  for (const char of line) {
    if (/\s/u.test(char)) {
      if (word) flush();
      space += char;
    } else if (FULL_WIDTH.test(char)) {
      flush();
      raw.push(char);
    } else {
      if (space) flush();
      word += char;
    }
  }
  flush();

  const tokens: string[] = [];
  let pendingPrefix = '';
  for (const token of raw) {
    if (KINSOKU_NO_END.test(token)) {
      pendingPrefix += token;
      continue;
    }
    if (KINSOKU_NO_START.test(token)) {
      const prev = tokens.at(-1);
      if (pendingPrefix) {
        tokens.push(pendingPrefix + token);
        pendingPrefix = '';
      } else if (prev !== undefined && prev.trim() !== '') {
        tokens[tokens.length - 1] = prev + token;
      } else {
        tokens.push(token);
      }
      continue;
    }
    if (pendingPrefix) {
      if (token.trim() === '') {
        pendingPrefix += token;
      } else {
        tokens.push(pendingPrefix + token);
        pendingPrefix = '';
      }
    } else {
      tokens.push(token);
    }
  }
  if (pendingPrefix) tokens.push(pendingPrefix);
  return tokens;
}

function wrapLine(line: string, maxEm: number): number[] {
  const lines: number[] = [];
  let current = 0;
  for (const token of tokenize(line)) {
    let width = measureEm(token);
    if (current + width <= maxEm) {
      current += width;
      continue;
    }
    // Whitespace that does not fit hangs past the edge instead of starting a line.
    if (token.trim() === '') continue;
    if (current > 0) lines.push(current);
    while (width > maxEm) {
      lines.push(maxEm);
      width -= maxEm;
    }
    current = width;
  }
  lines.push(current);
  return lines;
}

/** Estimated size of `text` without padding, honouring `\n` and wrapping at `maxWidth`. */
export function measureText(
  text: string,
  fontPx: number,
  maxWidth = Number.POSITIVE_INFINITY,
): Size {
  const maxEm = Math.max(maxWidth / fontPx, FULL_WIDTH_EM);
  const lines = text.split(/\r\n|\r|\n/).flatMap((line) => wrapLine(line, maxEm));
  return {
    width: Math.ceil(Math.max(...lines) * fontPx),
    height: Math.ceil(lines.length * fontPx * LINE_HEIGHT),
  };
}

export interface EstimateSizeOptions {
  /** Used by `sticky`, `shape`, and `text`. Defaults to `md`. */
  fontSize?: FontSize;
  /** Only used by `shape`. Defaults to `rectangle`. */
  shape?: ShapeKind;
  /** Keep this outer width and only derive the height. */
  width?: number;
  /** Label names rendered above the card text (`sticky` and `shape` only). */
  labelNames?: string[];
}

/** Estimated height of the wrapped `.card-labels` block for `labelNames` inside `availableWidth`. */
export function estimateLabelBlockHeight(labelNames: string[], availableWidth: number): number {
  if (labelNames.length === 0) return 0;
  const maxRowWidth = Math.max(LABEL_MIN_LINE_WIDTH, availableWidth - LABEL_BLOCK_PADDING_X);
  let rows = 1;
  let rowWidth = 0;
  for (const name of labelNames) {
    const pillWidth = measureText(name, LABEL_PILL_FONT_PX).width + LABEL_PILL_CHROME_X;
    if (rowWidth > 0 && rowWidth + LABEL_BLOCK_GAP + pillWidth > maxRowWidth) {
      rows += 1;
      rowWidth = pillWidth;
    } else {
      rowWidth = rowWidth === 0 ? pillWidth : rowWidth + LABEL_BLOCK_GAP + pillWidth;
    }
  }
  return LABEL_BLOCK_PADDING_TOP + rows * LABEL_PILL_ROW_HEIGHT + (rows - 1) * LABEL_BLOCK_GAP;
}

/** Outer size that fits `text` (the title, for a section) inside an element of `type`. */
export function estimateElementSize(
  type: BoxElement['type'],
  text: RichText,
  options: EstimateSizeOptions = {},
): Size {
  const rawText = plainText(text);
  if (type === 'section') {
    const titleWidth = measureText(rawText, BODY_FONT_PX).width + SECTION_PADDING * 2;
    return {
      width: options.width ?? Math.max(SECTION_DEFAULT_SIZE.width, titleWidth),
      height: SECTION_DEFAULT_SIZE.height,
    };
  }

  const metrics = boxMetrics(type, options.fontSize ?? 'md');
  const factor = type === 'shape' ? SHAPE_INSCRIBE_FACTOR[options.shape ?? 'rectangle'] : 1;
  const innerMaxWidth =
    (options.width === undefined ? metrics.maxWidth : options.width / factor) - metrics.padding * 2;
  const content = measureText(rawText, metrics.fontPx, innerMaxWidth);
  const outer = (inner: number) => Math.ceil((inner + metrics.padding * 2) * factor);
  const width = options.width ?? Math.max(metrics.minWidth, outer(content.width));
  const labelHeight =
    type !== 'text' && options.labelNames?.length
      ? estimateLabelBlockHeight(options.labelNames, width / factor)
      : 0;
  return {
    width,
    height: Math.max(metrics.minHeight, outer(content.height + labelHeight)),
  };
}

export interface TextOverflowWarning {
  id: string;
  code: 'TEXT_OVERFLOW';
  currentHeight: number;
  suggestedHeight: number;
}

export function resolveLabelNames(
  definitions: readonly LabelDefinition[],
  labelIds: readonly string[] | undefined,
): string[] | undefined {
  if (!labelIds?.length) return undefined;
  const byId = new Map(definitions.map((label) => [label.id, label.name]));
  return labelNamesFromMap(byId, labelIds);
}

function labelNamesFromMap(
  byId: ReadonlyMap<string, string>,
  labelIds: readonly string[] | undefined,
): string[] | undefined {
  if (!labelIds?.length) return undefined;
  const names: string[] = [];
  for (const id of new Set(labelIds)) {
    const name = byId.get(id);
    if (name !== undefined) names.push(name);
  }
  return names.length > 0 ? names : undefined;
}

/** Finds `sticky`, `shape`, and `text` elements whose `height` is smaller than their estimated fit. */
export function findTextOverflows(
  board: BoardDocument,
  ids?: Iterable<string>,
): TextOverflowWarning[] {
  const candidates = ids
    ? [...new Set(ids)].flatMap((id) => {
        const el = getElement(board.elements, id);
        return el ? [el] : [];
      })
    : Object.values(board.elements);

  const labelById = new Map(getBoardLabels(board).map((label) => [label.id, label.name]));
  const warnings: TextOverflowWarning[] = [];

  for (const el of candidates) {
    if (!isRichTextElement(el)) continue;
    const labelNames = isCard(el) ? labelNamesFromMap(labelById, el.labelIds) : undefined;
    const suggestedHeight = estimateElementSize(el.type, el.text, {
      width: el.width,
      shape: el.type === 'shape' ? el.shape : undefined,
      fontSize: el.fontSize,
      labelNames,
    }).height;
    if (el.height < suggestedHeight) {
      warnings.push({
        id: el.id,
        code: 'TEXT_OVERFLOW',
        currentHeight: el.height,
        suggestedHeight,
      });
    }
  }
  return warnings;
}

function boxMetrics(type: 'sticky' | 'shape' | 'text', fontSize: FontSize): BoxMetrics {
  switch (type) {
    case 'sticky':
      return { ...STICKY_METRICS, fontPx: resolveFontPx('sticky', fontSize) };
    case 'shape':
      return { ...SHAPE_METRICS, fontPx: resolveFontPx('shape', fontSize) };
    case 'text':
      return {
        fontPx: resolveFontPx('text', fontSize),
        padding: 4,
        minWidth: 24,
        minHeight: 0,
        maxWidth: 640,
      };
  }
}
