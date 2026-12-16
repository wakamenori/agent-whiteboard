import type { BoxElement, FontSize, ShapeKind } from './schema';

export interface Size {
  width: number;
  height: number;
}

/** Type metrics the size estimates assume. Render with the same values or text will not fit its box. */
export const LINE_HEIGHT = 1.5;
export const BODY_FONT_PX = 16;
export const LABEL_FONT_PX = 14;
export const TEXT_FONT_PX: Record<FontSize, number> = { sm: 14, md: 18, lg: 24, xl: 36 };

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

/** Full-width characters take one em, narrow ones about half of that. */
const FULL_WIDTH_EM = 1.1;
const NARROW_EM = FULL_WIDTH_EM / 2;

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
    em += FULL_WIDTH.test(char) ? FULL_WIDTH_EM : NARROW_EM;
  }
  return em;
}

/** Splits into units that must not be broken: whitespace runs, single full-width characters, and words. */
function tokenize(line: string): string[] {
  const tokens: string[] = [];
  let word = '';
  let space = '';
  const flush = () => {
    if (word) tokens.push(word);
    if (space) tokens.push(space);
    word = '';
    space = '';
  };
  for (const char of line) {
    if (/\s/u.test(char)) {
      if (word) flush();
      space += char;
    } else if (FULL_WIDTH.test(char)) {
      flush();
      tokens.push(char);
    } else {
      if (space) flush();
      word += char;
    }
  }
  flush();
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
  /** Only used by `text`. Defaults to `md`. */
  fontSize?: FontSize;
  /** Only used by `shape`. Defaults to `rectangle`. */
  shape?: ShapeKind;
  /** Keep this outer width and only derive the height. */
  width?: number;
}

/** Outer size that fits `text` (the title, for a section) inside an element of `type`. */
export function estimateElementSize(
  type: BoxElement['type'],
  text: string,
  options: EstimateSizeOptions = {},
): Size {
  if (type === 'section') {
    const titleWidth = measureText(text, BODY_FONT_PX).width + SECTION_PADDING * 2;
    return {
      width: options.width ?? Math.max(SECTION_DEFAULT_SIZE.width, titleWidth),
      height: SECTION_DEFAULT_SIZE.height,
    };
  }

  const metrics = boxMetrics(type, options.fontSize ?? 'md');
  const factor = type === 'shape' ? SHAPE_INSCRIBE_FACTOR[options.shape ?? 'rectangle'] : 1;
  const innerMaxWidth =
    (options.width === undefined ? metrics.maxWidth : options.width / factor) - metrics.padding * 2;
  const content = measureText(text, metrics.fontPx, innerMaxWidth);
  const outer = (inner: number) => Math.ceil((inner + metrics.padding * 2) * factor);
  return {
    width: options.width ?? Math.max(metrics.minWidth, outer(content.width)),
    height: Math.max(metrics.minHeight, outer(content.height)),
  };
}

function boxMetrics(type: 'sticky' | 'shape' | 'text', fontSize: FontSize): BoxMetrics {
  switch (type) {
    case 'sticky':
      return STICKY_METRICS;
    case 'shape':
      return SHAPE_METRICS;
    case 'text':
      return {
        fontPx: TEXT_FONT_PX[fontSize],
        padding: 4,
        minWidth: 24,
        minHeight: 0,
        maxWidth: 640,
      };
  }
}
