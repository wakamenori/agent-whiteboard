import { describe, expect, it } from 'vitest';
import { groupRichTextBlocks } from '../../src/web/drawing/RichText';

describe('groupRichTextBlocks', () => {
  it('splits plain strings on newlines and preserves empty paragraphs', () => {
    expect(groupRichTextBlocks('alpha\n\nbeta')).toEqual([
      { kind: 'paragraph', block: { runs: ['alpha'] } },
      { kind: 'paragraph', block: { runs: [] } },
      { kind: 'paragraph', block: { runs: ['beta'] } },
    ]);
    expect(groupRichTextBlocks('')).toEqual([{ kind: 'paragraph', block: { runs: [] } }]);
    expect(groupRichTextBlocks([])).toEqual([{ kind: 'paragraph', block: { runs: [] } }]);
  });

  it('groups consecutive same-kind list blocks while separating paragraphs and distinct list kinds', () => {
    expect(
      groupRichTextBlocks([
        { runs: [{ text: 'Title', bold: true }] },
        { list: 'bullet', runs: ['a'] },
        { list: 'bullet', runs: ['b', { br: true }, 'c'] },
        { list: 'ordered', runs: ['1'] },
        { list: 'ordered', runs: ['2'] },
        { runs: [] },
        { list: 'bullet', runs: ['tail'] },
      ]),
    ).toEqual([
      { kind: 'paragraph', block: { runs: [{ text: 'Title', bold: true }] } },
      {
        kind: 'bullet',
        blocks: [
          { list: 'bullet', runs: ['a'] },
          { list: 'bullet', runs: ['b', { br: true }, 'c'] },
        ],
      },
      {
        kind: 'ordered',
        blocks: [
          { list: 'ordered', runs: ['1'] },
          { list: 'ordered', runs: ['2'] },
        ],
      },
      { kind: 'paragraph', block: { runs: [] } },
      { kind: 'bullet', blocks: [{ list: 'bullet', runs: ['tail'] }] },
    ]);
  });
});
