import { z } from 'zod';

export const SafeHrefSchema = z
  .url({ protocol: /^https?$/i, error: 'href must be a valid http(s) URL' })
  .regex(/^https?:\/\//i, 'href must start with http:// or https://');

export const RichTextStyledRunSchema = z
  .strictObject({
    text: z.string(),
    bold: z.literal(true).optional(),
    italic: z.literal(true).optional(),
    strike: z.literal(true).optional(),
    code: z.literal(true).optional(),
    href: SafeHrefSchema.optional(),
  })
  .superRefine((run, ctx) => {
    if (run.code && (run.bold || run.italic || run.strike || run.href !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['code'],
        message: 'inline code cannot be combined with bold, italic, strike, or href',
      });
    }
  });

export const RichTextBreakRunSchema = z.strictObject({
  br: z.literal(true),
});

export const RichTextRunSchema = z.union([
  z.string(),
  RichTextBreakRunSchema,
  RichTextStyledRunSchema,
]);

export const RichTextListSchema = z.enum(['bullet', 'ordered']);

export const RichTextBlockSchema = z.strictObject({
  list: RichTextListSchema.optional(),
  runs: z.array(RichTextRunSchema),
});

export const RichTextSchema = z.union([z.string(), z.array(RichTextBlockSchema)]);

export type RichTextStyledRun = z.infer<typeof RichTextStyledRunSchema>;
export type RichTextBreakRun = z.infer<typeof RichTextBreakRunSchema>;
export type RichTextRun = z.infer<typeof RichTextRunSchema>;
export type RichTextList = z.infer<typeof RichTextListSchema>;
export type RichTextBlock = z.infer<typeof RichTextBlockSchema>;
export type RichText = z.infer<typeof RichTextSchema>;

function isBreakRun(run: RichTextRun): run is RichTextBreakRun {
  return typeof run === 'object' && 'br' in run;
}

function isStyledRun(run: RichTextRun): run is RichTextStyledRun {
  return typeof run === 'object' && !('br' in run);
}

function sameMarks(a: RichTextStyledRun, b: RichTextStyledRun): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.href === b.href
  );
}

function canonicalStyledRun(run: RichTextStyledRun): RichTextRun | null {
  if (run.text.length === 0) return null;
  if (run.code) return { text: run.text, code: true };
  if (!run.bold && !run.italic && !run.strike && run.href === undefined) {
    return run.text;
  }
  const normalized: RichTextStyledRun = { text: run.text };
  if (run.bold) normalized.bold = true;
  if (run.italic) normalized.italic = true;
  if (run.strike) normalized.strike = true;
  if (run.href !== undefined) normalized.href = run.href;
  return normalized;
}

function pushNormalizedRun(out: RichTextRun[], next: RichTextRun): void {
  const prev = out.at(-1);
  if (typeof next === 'string') {
    if (next.length === 0) return;
    if (typeof prev === 'string') {
      out[out.length - 1] = prev + next;
    } else {
      out.push(next);
    }
    return;
  }
  if (isBreakRun(next)) {
    out.push({ br: true });
    return;
  }
  if (prev !== undefined && isStyledRun(prev) && sameMarks(prev, next)) {
    out[out.length - 1] = { ...prev, text: prev.text + next.text };
    return;
  }
  out.push(next);
}

function normalizeBlock(block: RichTextBlock): RichTextBlock {
  const runs: RichTextRun[] = [];
  for (const run of block.runs) {
    if (typeof run === 'string') {
      pushNormalizedRun(runs, run);
    } else if (isBreakRun(run)) {
      pushNormalizedRun(runs, run);
    } else {
      const canonical = canonicalStyledRun(run);
      if (canonical !== null) pushNormalizedRun(runs, canonical);
    }
  }
  return block.list ? { list: block.list, runs } : { runs };
}

function isPlainUnlistedBlock(block: RichTextBlock): boolean {
  if (block.list !== undefined) return false;
  return block.runs.every((run) => typeof run === 'string');
}

function blockPlainLine(block: RichTextBlock): string {
  const first = block.runs[0];
  return typeof first === 'string' ? first : '';
}

/**
 * Normalizes a RichText value into canonical form:
 * - merges adjacent plain strings and adjacent styled runs with identical marks,
 * - drops empty text runs and unwraps unmarked styled runs to `string`,
 * - enforces inline `code` exclusivity,
 * - collapses all-plain un-listed blocks to a `\n`-joined `string`,
 * - preserves empty paragraphs and `{ br: true }` soft breaks.
 */
export function normalizeRichText(value: RichText): RichText {
  if (typeof value === 'string') return value;
  const blocks = value.map(normalizeBlock);
  if (blocks.length === 0) return '';
  if (blocks.every(isPlainUnlistedBlock)) {
    return blocks.map(blockPlainLine).join('\n');
  }
  return blocks;
}

/** Projects a RichText value to plain text without formatting markup. */
export function plainText(value: RichText): string {
  if (typeof value === 'string') return value;
  return value
    .map((block) =>
      block.runs
        .map((run) => {
          if (typeof run === 'string') return run;
          if (isBreakRun(run)) return '\n';
          return run.text;
        })
        .join(''),
    )
    .join('\n');
}

function runsEqual(a: RichTextRun, b: RichTextRun): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (isBreakRun(a) || isBreakRun(b)) return isBreakRun(a) && isBreakRun(b);
  return a.text === b.text && sameMarks(a, b);
}

/** Compares two RichText values for canonical equality. */
export function richTextEqual(a: RichText, b: RichText): boolean {
  if (a === b) return true;
  const na = normalizeRichText(a);
  const nb = normalizeRichText(b);
  if (typeof na === 'string' || typeof nb === 'string') return na === nb;
  if (na.length !== nb.length) return false;
  return na.every((blockA, i) => {
    const blockB = nb[i];
    if (!blockB || blockA.list !== blockB.list || blockA.runs.length !== blockB.runs.length) {
      return false;
    }
    return blockA.runs.every((runA, j) => {
      const runB = blockB.runs[j];
      return runB !== undefined && runsEqual(runA, runB);
    });
  });
}

/** Parses an external link href if it matches the safe http/https contract. */
export function parseSafeHref(raw: string | null | undefined): string | null {
  const parsed = raw ? SafeHrefSchema.safeParse(raw.trim()) : null;
  return parsed?.success ? parsed.data : null;
}

export type RichTextBlockGroup =
  | { kind: 'paragraph'; block: RichTextBlock }
  | { kind: 'bullet' | 'ordered'; blocks: RichTextBlock[] };

/** Groups canonical `RichText` into consecutive paragraph, bullet-list, and ordered-list segments. */
export function groupRichTextBlocks(value: RichText): RichTextBlockGroup[] {
  if (typeof value === 'string') {
    return value
      .split(/\r\n|\r|\n/)
      .map((line) => ({ kind: 'paragraph', block: { runs: line ? [line] : [] } }));
  }
  if (value.length === 0) {
    return [{ kind: 'paragraph', block: { runs: [] } }];
  }
  const groups: RichTextBlockGroup[] = [];
  for (const block of value) {
    if (block.list) {
      const prev = groups.at(-1);
      if (prev && prev.kind === block.list) prev.blocks.push(block);
      else groups.push({ kind: block.list, blocks: [block] });
    } else {
      groups.push({ kind: 'paragraph', block });
    }
  }
  return groups;
}
