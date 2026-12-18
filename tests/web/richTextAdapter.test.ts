import { toggleMark } from 'prosemirror-commands';
import { DOMParser as PmDOMParser } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';
import { normalizeRichText, type RichText } from '../../src/shared';
import {
  astToPmDoc,
  clearFormattingCommand,
  computeActiveState,
  createRichTextState,
  enterInListCommand,
  hardBreakCommand,
  pmDocToAst,
  pmSchema,
  setLinkCommand,
  toggleListCommand,
  unsetLinkCommand,
} from '../../src/web/board/richTextAdapter';

describe('ProseMirror richTextAdapter AST round-trips', () => {
  const roundTripCases: Array<{ name: string; input: RichText; expected?: RichText }> = [
    { name: 'empty string', input: '' },
    { name: 'plain single line', input: 'Hello whiteboard' },
    { name: 'plain multi-line with empty paragraph', input: 'Line 1\n\nLine 3' },
    {
      name: 'Japanese punctuation with bold run (これは「重要」です)',
      input: [{ runs: ['これは', { text: '「重要」', bold: true }, 'です'] }],
    },
    {
      name: 'overlapping bold, italic, strike, and https link',
      input: [
        {
          runs: [
            { text: 'Check ', bold: true },
            { text: 'docs', bold: true, italic: true, href: 'https://example.com/docs' },
            { text: ' old', strike: true },
          ],
        },
      ],
    },
    {
      name: 'literal markdown characters stay plain text',
      input: '**not bold** *not italic* `not code` ~~not strike~~',
    },
    {
      name: '1-level bullet and ordered lists with soft break and empty paragraph',
      input: [
        { runs: [{ text: 'Header', bold: true }] },
        { list: 'bullet', runs: ['First item', { br: true }, 'continued'] },
        { list: 'bullet', runs: [{ text: 'pnpm check', code: true }, ' passes'] },
        { runs: [] },
        { list: 'ordered', runs: ['Step 1'] },
        { list: 'ordered', runs: [{ text: 'Step 2', italic: true }] },
      ],
    },
    {
      name: 'empty block array normalizes to empty string',
      input: [],
      expected: '',
    },
  ];

  for (const tc of roundTripCases) {
    it(`round-trips: ${tc.name}`, () => {
      const doc = astToPmDoc(tc.input);
      const out = pmDocToAst(doc);
      expect(out).toEqual(tc.expected ?? normalizeRichText(tc.input));
    });
  }

  it('strips unsafe javascript: hrefs in astToPmDoc and enforces code exclusivity', () => {
    const unsafeAst: RichText = [
      {
        runs: [
          { text: 'click', href: 'javascript:alert(1)' },
          { text: 'code', code: true, bold: true },
        ],
      },
    ];
    const doc = astToPmDoc(unsafeAst);
    expect(pmDocToAst(doc)).toEqual([{ runs: ['click', { text: 'code', code: true }] }]);
  });
});

describe('ProseMirror richTextAdapter commands and mark exclusivity', () => {
  it('enforces inline code exclusivity bidirectionally (bold <-> code)', () => {
    let state = createRichTextState('hello');
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));

    toggleMark(pmSchema.marks.bold!)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ runs: [{ text: 'hello', bold: true }] }]);

    // Applying code strips bold
    toggleMark(pmSchema.marks.code!)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ runs: [{ text: 'hello', code: true }] }]);

    // Applying bold strips code
    toggleMark(pmSchema.marks.bold!)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ runs: [{ text: 'hello', bold: true }] }]);
  });

  it('toggles bullet <-> ordered lists cleanly and splits/lifts items on Enter', () => {
    let state = createRichTextState('Item one');
    toggleListCommand('bullet')(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ list: 'bullet', runs: ['Item one'] }]);
    expect(computeActiveState(state)).toMatchObject({ bullet: true, ordered: false });

    // Switch bullet -> ordered directly
    toggleListCommand('ordered')(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ list: 'ordered', runs: ['Item one'] }]);
    expect(computeActiveState(state)).toMatchObject({ bullet: false, ordered: true });

    // Enter on non-empty item splits list item
    enterInListCommand(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([
      { list: 'ordered', runs: ['Item one'] },
      { list: 'ordered', runs: [] },
    ]);

    // Enter on empty second item lifts it back to paragraph
    enterInListCommand(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ list: 'ordered', runs: ['Item one'] }, { runs: [] }]);
  });

  it('supports setLink, unsetLink, hardBreak, and clearFormatting with SafeHrefSchema validation', () => {
    let state = createRichTextState('visit docs');
    const range = { from: 7, to: 11 };

    // Reject unsafe protocol
    expect(setLinkCommand('javascript:alert(1)', range)(state)).toBe(false);

    // Apply valid link
    expect(
      setLinkCommand('https://example.com', range)(state, (tr) => {
        state = state.apply(tr);
      }),
    ).toBe(true);
    expect(pmDocToAst(state.doc)).toEqual([
      { runs: ['visit ', { text: 'docs', href: 'https://example.com' }] },
    ]);
    expect(computeActiveState(state)).toMatchObject({
      link: true,
      linkHref: 'https://example.com',
    });

    // Unset link
    unsetLinkCommand(range)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toBe('visit docs');

    // Hard break
    state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
    hardBreakCommand(state, (tr) => {
      state = state.apply(tr);
    });
    expect(pmDocToAst(state.doc)).toEqual([{ runs: ['visit docs', { br: true }] }]);

    // Clear formatting strips marks and lifts list
    let listState = createRichTextState([
      { list: 'bullet', runs: [{ text: 'styled', bold: true, italic: true }] },
    ]);
    listState = listState.apply(
      listState.tr.setSelection(TextSelection.create(listState.doc, 3, 9)),
    );
    clearFormattingCommand(listState, (tr) => {
      listState = listState.apply(tr);
    });
    expect(pmDocToAst(listState.doc)).toBe('styled');
  });

  it('triggers live Markdown inputrules for bold, italic, code, strike, and lists', () => {
    function typeRule(initial: string, typedText: string) {
      let state = createRichTextState(initial);
      const from = state.selection.from;
      const plugin = state.plugins.find((p) => typeof p.props.handleTextInput === 'function');
      expect(plugin).toBeDefined();
      const fakeView = {
        state,
        dispatch(tr: Parameters<typeof state.apply>[0]) {
          state = state.apply(tr);
        },
      };
      const handled = plugin!.props.handleTextInput!.call(
        plugin!,
        fakeView as never,
        from,
        from,
        typedText,
        () => state.tr.insertText(typedText, from, from),
      );
      expect(handled).toBe(true);
      return pmDocToAst(state.doc);
    }

    expect(typeRule('**重要*', '*')).toEqual([{ runs: [{ text: '重要', bold: true }] }]);
    expect(typeRule('*斜体', '*')).toEqual([{ runs: [{ text: '斜体', italic: true }] }]);
    expect(typeRule('`code', '`')).toEqual([{ runs: [{ text: 'code', code: true }] }]);
    expect(typeRule('~~old~', '~')).toEqual([{ runs: [{ text: 'old', strike: true }] }]);
    expect(typeRule('-', ' ')).toEqual([{ list: 'bullet', runs: [] }]);
    expect(typeRule('1.', ' ')).toEqual([{ list: 'ordered', runs: [] }]);
  });

  it('schema DOMParser rejects javascript: links on paste (when DOM is present)', () => {
    if (typeof document === 'undefined') return;
    const div = document.createElement('div');
    div.innerHTML = '<p><a href="javascript:alert(1)">bad</a> <a href="https://ok.test">ok</a></p>';
    const doc = PmDOMParser.fromSchema(pmSchema).parse(div);
    expect(pmDocToAst(doc)).toEqual([{ runs: ['bad ', { text: 'ok', href: 'https://ok.test' }] }]);
  });
});
