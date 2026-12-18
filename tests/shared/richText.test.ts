import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  BODY_FONT_PX,
  createBoardDocument,
  estimateElementSize,
  LINE_HEIGHT,
  measureRichText,
  measureText,
  normalizeRichText,
  plainText,
  resolveFontPx,
  richTextEqual,
  RichTextSchema,
  SafeHrefSchema,
  type RichText,
} from '../../src/shared';
import { boardWith, element, section, sticky } from './helpers';

describe('RichText AST and normalization', () => {
  it('validates http(s) URLs and rejects unsafe or malformed hrefs', () => {
    expect(SafeHrefSchema.safeParse('https://example.com/docs?q=1#top').success).toBe(true);
    expect(SafeHrefSchema.safeParse('http://localhost:43817/b/test').success).toBe(true);
    expect(SafeHrefSchema.safeParse('HTTPS://EXAMPLE.COM').success).toBe(true);

    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'file:///etc/passwd',
      'http:missing-slashes',
      'https://not a valid host',
      '',
    ]) {
      expect(SafeHrefSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('enforces inline code exclusivity at the schema boundary', () => {
    expect(RichTextSchema.safeParse([{ runs: [{ text: 'pnpm check', code: true }] }]).success).toBe(
      true,
    );
    expect(
      RichTextSchema.safeParse([
        {
          runs: [
            {
              text: 'styled link',
              bold: true,
              italic: true,
              strike: true,
              href: 'https://example.com',
            },
          ],
        },
      ]).success,
    ).toBe(true);

    for (const invalidRun of [
      { text: 'x', code: true, bold: true },
      { text: 'x', code: true, italic: true },
      { text: 'x', code: true, strike: true },
      { text: 'x', code: true, href: 'https://example.com' },
    ]) {
      expect(RichTextSchema.safeParse([{ runs: [invalidRun] }]).success).toBe(false);
    }
  });

  it('normalizes runs, merges identical marks, unwraps unmarked runs, and collapses plain blocks', () => {
    expect(normalizeRichText('plain\ntext')).toBe('plain\ntext');
    expect(normalizeRichText([])).toBe('');
    expect(normalizeRichText([{ runs: [] }])).toBe('');
    expect(normalizeRichText([{ runs: [] }, { runs: [] }])).toBe('\n');
    expect(normalizeRichText([{ runs: ['hello', '', ' world'] }])).toBe('hello world');
    expect(normalizeRichText([{ runs: [{ text: 'unmarked' }, { text: '', bold: true }] }])).toBe(
      'unmarked',
    );
    expect(normalizeRichText([{ runs: ['line 1'] }, { runs: [{ text: 'line 2' }] }])).toBe(
      'line 1\nline 2',
    );

    // Merges adjacent styled runs with identical marks
    expect(
      normalizeRichText([
        {
          runs: [
            { text: 'foo', bold: true },
            { text: 'bar', bold: true },
            { text: '', bold: true },
            ' ',
            { text: 'baz', italic: true },
          ],
        },
      ]),
    ).toEqual([{ runs: [{ text: 'foobar', bold: true }, ' ', { text: 'baz', italic: true }] }]);

    // Preserves empty paragraphs alongside formatted blocks and preserves { br: true }
    const withBrAndEmpty: RichText = [
      { runs: [{ text: 'Title', bold: true }] },
      { runs: [] },
      { runs: ['line a', { br: true }, 'line b'] },
    ];
    expect(normalizeRichText(withBrAndEmpty)).toEqual(withBrAndEmpty);
    expect(normalizeRichText(normalizeRichText(withBrAndEmpty))).toEqual(withBrAndEmpty);

    // Preserves list blocks even when runs are plain strings
    const listBlocks: RichText = [
      { list: 'bullet', runs: ['first', ' item'] },
      { list: 'ordered', runs: ['second'] },
    ];
    expect(normalizeRichText(listBlocks)).toEqual([
      { list: 'bullet', runs: ['first item'] },
      { list: 'ordered', runs: ['second'] },
    ]);
  });

  it('projects plainText and compares canonical equality with richTextEqual', () => {
    const rich: RichText = [
      { runs: ['これは', { text: '「重要」', bold: true }, 'です'] },
      { list: 'bullet', runs: ['Run ', { text: 'pnpm check', code: true }, { br: true }, 'now'] },
    ];
    expect(plainText(rich)).toBe('これは「重要」です\nRun pnpm check\nnow');
    expect(plainText('raw')).toBe('raw');

    expect(richTextEqual('a\nb', [{ runs: ['a'] }, { runs: [{ text: 'b' }] }])).toBe(true);
    expect(
      richTextEqual(
        [
          {
            runs: [
              { text: 'hi', bold: true },
              { text: '!', bold: true },
            ],
          },
        ],
        [{ runs: [{ text: 'hi!', bold: true }] }],
      ),
    ).toBe(true);
    expect(richTextEqual('a\nb', [{ runs: ['a', { br: true }, 'b'] }])).toBe(false);
  });
});

describe('v2 operations, styles, and free-point connectors', () => {
  it('normalizes rich text on upsert/update, clears borderColor with null, and resizes card fontSize', () => {
    const base = boardWith({
      op: 'upsert',
      element: {
        id: 'card',
        type: 'shape',
        shape: 'rounded',
        text: [{ runs: ['plain', ' text'] }],
        fillStyle: 'soft',
        borderStyle: 'dashed',
        borderColor: 'red-bold',
        textAlign: 'left',
        fontSize: 'sm',
      },
    });
    expect(base.version).toBe(2);
    const card = element(base, 'card', 'shape');
    expect(card.text).toBe('plain text');
    expect(card.fillStyle).toBe('soft');
    expect(card.borderStyle).toBe('dashed');
    expect(card.borderColor).toBe('red-bold');
    expect(card.textAlign).toBe('left');
    expect(card.fontSize).toBe('sm');

    const updated = applyOperations(base, [
      {
        op: 'update',
        id: 'card',
        patch: {
          borderColor: null,
          fontSize: 'xl',
          text: [
            { runs: [{ text: 'Heading', bold: true }] },
            { list: 'bullet', runs: ['Line 1', { br: true }, 'Line 2'] },
          ],
        },
      },
    ]).board;
    const after = element(updated, 'card', 'shape');
    expect(after).not.toHaveProperty('borderColor');
    expect(after.fontSize).toBe('xl');
    expect(after.height).toBeGreaterThan(card.height);
    expect(BoardDocumentSchema.parse(updated)).toEqual(updated);

    expect(resolveFontPx('sticky')).toBe(16);
    expect(resolveFontPx('shape', 'lg')).toBe(20);
    expect(resolveFontPx('text')).toBe(18);
  });

  it('supports free-point connectors, preserves them on unrelated deletes, and translates them on section layout', () => {
    const doc = boardWith(
      section('sec1', { x: 0, y: 0, width: 400, height: 300 }),
      section('sec2', { x: 0, y: 0, width: 400, height: 300 }),
      sticky('a', { sectionId: 'sec1', x: 20, y: 80 }),
      {
        op: 'upsert',
        element: {
          id: 'axis',
          type: 'connector',
          sectionId: 'sec2',
          start: { kind: 'point', x: 40, y: 100 },
          end: { kind: 'point', x: 320, y: 100 },
          routing: 'straight',
          strokeStyle: 'dashed',
          strokeWidth: 'thick',
          startHead: 'dot',
          endHead: 'diamond',
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'hybrid',
          type: 'connector',
          start: { kind: 'box', id: 'a', side: 'right' },
          end: { kind: 'point', x: 300, y: 120 },
        },
      },
    );

    const axisBefore = element(doc, 'axis', 'connector');
    const sec2Before = element(doc, 'sec2', 'section');
    const laidOut = applyOperations(doc, [{ op: 'layout', mode: 'grid', gap: 40 }]).board;
    const sec2After = element(laidOut, 'sec2', 'section');
    const axisAfter = element(laidOut, 'axis', 'connector');
    const dx = sec2After.x - sec2Before.x;
    const dy = sec2After.y - sec2Before.y;
    expect(axisAfter.start).toEqual({
      kind: 'point',
      x: (axisBefore.start.kind === 'point' ? axisBefore.start.x : 0) + dx,
      y: (axisBefore.start.kind === 'point' ? axisBefore.start.y : 0) + dy,
    });
    expect(axisAfter.end).toEqual({
      kind: 'point',
      x: (axisBefore.end.kind === 'point' ? axisBefore.end.x : 0) + dx,
      y: (axisBefore.end.kind === 'point' ? axisBefore.end.y : 0) + dy,
    });

    // Deleting box `a` cascades to `hybrid`, but keeps free-point `axis`.
    const afterDelete = applyOperations(laidOut, [{ op: 'delete', id: 'a' }]);
    expect(afterDelete.deletedIds.sort()).toEqual(['a', 'hybrid']);
    expect(afterDelete.board.elements.axis).toBeDefined();
    expect(createBoardDocument({ title: 'V2' }).version).toBe(2);
  });
});

describe('measureRichText and formatted element sizing', () => {
  it('matches measureText strictly for plain string inputs and plain unlisted blocks', () => {
    const samples = [
      '',
      'Hello world',
      'a\n\nb',
      'これは「重要」です',
      '認証サーバーはトークンを検証してからリクエストを後段へ転送します。'.repeat(3),
    ];
    for (const sample of samples) {
      expect(measureRichText(sample, BODY_FONT_PX)).toEqual(measureText(sample, BODY_FONT_PX));
      expect(measureRichText(sample, BODY_FONT_PX, 200)).toEqual(
        measureText(sample, BODY_FONT_PX, 200),
      );
    }
    expect(
      measureRichText([{ runs: ['line 1'] }, { runs: ['line 2'] }], BODY_FONT_PX, 200),
    ).toEqual(measureText('line 1\nline 2', BODY_FONT_PX, 200));
    expect(measureRichText([], BODY_FONT_PX)).toEqual(measureText('', BODY_FONT_PX));
  });

  it('measures bold CJK and inline code runs wider than plain text without splitting across mark boundaries', () => {
    const plainJa = 'これは「重要」です';
    const boldJa: RichText = [{ runs: ['これは', { text: '「重要」', bold: true }, 'です'] }];
    expect(measureRichText(boldJa, BODY_FONT_PX).width).toBeGreaterThan(
      measureText(plainJa, BODY_FONT_PX).width,
    );

    // Kinsoku brackets stay bound across a mark boundary (`「` plain + `重` bold, `要` bold + `」` plain).
    const crossMarkKinsoku: RichText = [
      { runs: ['これは「', { text: '重要', bold: true }, '」です'] },
    ];
    const singleLineWidth = measureRichText(crossMarkKinsoku, BODY_FONT_PX).width;
    // Wrapping just before the opening bracket should move `「重` together instead of stranding `「`.
    const wrapped = measureRichText(crossMarkKinsoku, BODY_FONT_PX, singleLineWidth - 10);
    expect(wrapped.height).toBe(Math.ceil(2 * BODY_FONT_PX * LINE_HEIGHT));

    // A Latin word split across mark boundaries stays one unbroken word token.
    const splitWord: RichText = [{ runs: ['un', { text: 'break', bold: true }, 'able'] }];
    const splitWordSize = measureRichText(splitWord, BODY_FONT_PX);
    // Give enough room for the full word; if it had split at mark boundaries, width would still fit,
    // so test wrapping with a preceding word: `a unbreakable` at a tight width wraps the whole word to line 2.
    const withLeadPlain: RichText = [{ runs: ['a ', 'un', { text: 'break', bold: true }, 'able'] }];
    const wrappedWord = measureRichText(withLeadPlain, BODY_FONT_PX, splitWordSize.width + 2);
    expect(wrappedWord.height).toBe(Math.ceil(2 * BODY_FONT_PX * LINE_HEIGHT));
    expect(wrappedWord.width).toBe(splitWordSize.width);

    // Inline code adds horizontal padding compared to plain text.
    const plainCode = 'Run pnpm check';
    const richCode: RichText = [{ runs: ['Run ', { text: 'pnpm check', code: true }] }];
    expect(measureRichText(richCode, BODY_FONT_PX).width).toBeGreaterThan(
      measureText(plainCode, BODY_FONT_PX).width,
    );
    expect(estimateElementSize('text', richCode).width).toBeGreaterThan(
      estimateElementSize('text', plainCode).width,
    );
  });

  it('accounts for bullet/ordered list indents, two-digit ordered markers, soft breaks, and empty blocks', () => {
    const singleLine = estimateElementSize('shape', 'Release checklist item', { width: 220 });
    const bulletWithBreak = estimateElementSize(
      'shape',
      [
        {
          list: 'bullet',
          runs: ['Release checklist item', { br: true }, 'Second line in same item'],
        },
        { list: 'bullet', runs: ['Follow-up item'] },
      ],
      { width: 220 },
    );
    expect(bulletWithBreak.height).toBeGreaterThan(singleLine.height);

    // List indent contributes to auto-width and reduces available wrap width for fixed-width boxes.
    const itemText = 'テスト項目の説明テキストです';
    const plainAuto = estimateElementSize('text', itemText);
    const bulletAuto = estimateElementSize('text', [{ list: 'bullet', runs: [itemText] }]);
    expect(bulletAuto.width).toBeGreaterThan(plainAuto.width);

    // At the exact plain-text single-line width, the bullet indent forces wrapping to 2 lines.
    const bulletWrapped = estimateElementSize('text', [{ list: 'bullet', runs: [itemText] }], {
      width: plainAuto.width,
    });
    expect(bulletWrapped.height).toBeGreaterThan(plainAuto.height);

    // Ordered lists with >= 10 items reserve extra width for the two-digit marker.
    const nineItems: RichText = Array.from({ length: 9 }, () => ({
      list: 'ordered' as const,
      runs: ['item'],
    }));
    const tenItems: RichText = Array.from({ length: 10 }, () => ({
      list: 'ordered' as const,
      runs: ['item'],
    }));
    expect(measureRichText(tenItems, BODY_FONT_PX).width).toBeGreaterThan(
      measureRichText(nineItems, BODY_FONT_PX).width,
    );

    // Empty blocks reserve one line height each.
    const twoBlocks: RichText = [{ runs: [{ text: 'Header', bold: true }] }, { runs: ['Body'] }];
    const withEmptyBlock: RichText = [
      { runs: [{ text: 'Header', bold: true }] },
      { runs: [] },
      { runs: ['Body'] },
    ];
    expect(measureRichText(withEmptyBlock, BODY_FONT_PX).height).toBe(
      measureRichText(twoBlocks, BODY_FONT_PX).height + Math.ceil(BODY_FONT_PX * LINE_HEIGHT),
    );
    expect(estimateElementSize('text', withEmptyBlock).height).toBeGreaterThan(
      estimateElementSize('text', twoBlocks).height,
    );

    // Diamond and ellipse shapes inscribe formatted list content with larger outer dimensions.
    const listCard: RichText = [
      { runs: [{ text: '判断基準', bold: true }] },
      { list: 'ordered', runs: ['影響範囲を確認', { br: true }, 'ロールバック手順を用意'] },
    ];
    const rectSize = estimateElementSize('shape', listCard, { shape: 'rectangle' });
    const ellipseSize = estimateElementSize('shape', listCard, { shape: 'ellipse' });
    const diamondSize = estimateElementSize('shape', listCard, { shape: 'diamond' });
    expect(ellipseSize.height).toBeGreaterThan(rectSize.height);
    expect(diamondSize.height).toBeGreaterThan(ellipseSize.height);
  });
});
