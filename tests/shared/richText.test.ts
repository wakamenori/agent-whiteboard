import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  createBoardDocument,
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
