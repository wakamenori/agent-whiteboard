import { describe, expect, it } from 'vitest';
import {
  AGENT_REQUEST_MODES,
  buildAgentRequest,
  chooseMode,
  copyFeedback,
  createAgentRequestTarget,
  describeCount,
  isDraftEdited,
  templateDraft,
  type AgentRequestTarget,
} from '../../src/web/board/canvas/agentRequestText';

function target(ids: string[], boardId = 'board_abc123'): AgentRequestTarget {
  const result = createAgentRequestTarget(boardId, ids);
  if (!result) throw new Error('expected a request target');
  return result;
}

function listedIds(text: string): unknown {
  const line = text.split('\n').find((row) => row.startsWith('Element IDs'));
  return JSON.parse(line?.slice(line.indexOf('[')) ?? 'null');
}

describe('createAgentRequestTarget', () => {
  it('has no target when nothing is selected', () => {
    expect(createAgentRequestTarget('board_abc123', [])).toBeUndefined();
  });

  it('keeps selection order and drops repeated IDs', () => {
    expect(createAgentRequestTarget('board_abc123', ['b', 'a', 'b', 'c'])).toEqual({
      boardId: 'board_abc123',
      ids: ['b', 'a', 'c'],
    });
  });

  it('freezes the IDs so later selection changes do not reach the request', () => {
    const selection = ['a', 'b'];
    const frozen = target(selection);
    selection.push('c');
    selection[0] = 'z';
    expect(frozen.ids).toEqual(['a', 'b']);
  });
});

describe('buildAgentRequest', () => {
  it.each(AGENT_REQUEST_MODES)(
    '%s names the board, every ID, the re-read, and the stop rule',
    (mode) => {
      const text = buildAgentRequest(target(['n1', 'n2', 'n3']), mode);
      expect(text).toContain('Board ID: board_abc123');
      expect(text).toContain('Element IDs (3): ["n1","n2","n3"]');
      expect(text).toContain('`wb get board_abc123` with `--ids`');
      expect(text).toContain('`wb apply board_abc123`');
      expect(text).toContain('do not use `wb get --focused`');
      expect(text).toContain('If any is missing, stop, list the missing IDs, and change nothing.');
    },
  );

  it('lists a single element', () => {
    const text = buildAgentRequest(target(['only']), 'summary');
    expect(text).toContain('Element IDs (1): ["only"]');
  });

  it('writes IDs with every allowed punctuation mark so the list parses back exactly', () => {
    const ids = ['sec.auth:v2', 'n-1_a', 'A0.b:c-d_e'];
    const text = buildAgentRequest(target(ids, 'board_X-9_z'), 'extend');
    expect(listedIds(text)).toEqual(ids);
    expect(text).toContain('`wb get board_X-9_z`');
  });

  it('keeps IDs that the agent may no longer find, so the agent can report them', () => {
    const text = buildAgentRequest(target(['kept', 'deleted-by-cli']), 'classify');
    expect(listedIds(text)).toEqual(['kept', 'deleted-by-cli']);
    expect(text).toContain('If any is missing, stop');
  });

  it('summarizes into one new text element and leaves the selection in place', () => {
    const text = buildAgentRequest(target(['a']), 'summary');
    expect(text).toContain('one new `text` element');
    expect(text).toContain('leave every existing element as it is');
  });

  it('adds only the labels the user agrees to', () => {
    const text = buildAgentRequest(target(['a']), 'classify');
    expect(text).toContain('wait for my answer before you change the board');
    expect(text).toContain('define only the labels I agree to');
    expect(text).toContain('`addLabelIds`');
  });

  it('extends without moving the existing elements', () => {
    const text = buildAgentRequest(target(['a']), 'extend');
    expect(text).toContain('new IDs');
    expect(text).toContain('do not run a top-level `layout`');
  });
});

describe('request draft', () => {
  const request = target(['a', 'b']);

  it('switches template while the text is unedited', () => {
    const next = chooseMode(request, templateDraft(request, 'summary'), 'extend');
    expect(next).toEqual(templateDraft(request, 'extend'));
    expect(isDraftEdited(request, next)).toBe(false);
  });

  it('keeps edited text, including special characters, when the task changes', () => {
    const text = `${templateDraft(request, 'summary').text}\n日本語 "quotes" \`ticks\` <tag> & $HOME`;
    const next = chooseMode(request, { mode: 'summary', text }, 'classify');
    expect(next).toEqual({ mode: 'classify', text });
    expect(isDraftEdited(request, next)).toBe(true);
  });

  it('counts the draft as unedited again once it matches its template', () => {
    const draft = templateDraft(request, 'classify');
    expect(isDraftEdited(request, { ...draft, text: `${draft.text} ` })).toBe(true);
    expect(isDraftEdited(request, { ...draft })).toBe(false);
  });
});

describe('copyFeedback', () => {
  const text = buildAgentRequest(target(['a']), 'summary');

  it('says nothing before the first copy', () => {
    expect(copyFeedback(undefined, text)).toBe('');
  });

  it('confirms a copy of the current text', () => {
    expect(copyFeedback({ copied: true, text }, text)).toBe(
      'Copied. Paste it into your agent chat.',
    );
  });

  it('asks for a manual copy when the clipboard is refused', () => {
    expect(copyFeedback({ copied: false, text }, text)).toMatch(/press ⌘C or Ctrl\+C/);
  });

  it('drops feedback for text that changed after the copy attempt', () => {
    expect(copyFeedback({ copied: true, text }, `${text}!`)).toBe('');
    expect(copyFeedback({ copied: false, text }, `${text}!`)).toBe('');
  });
});

describe('describeCount', () => {
  it.each([
    [1, '1 element'],
    [3, '3 elements'],
    [100, '100 elements'],
  ])('%i reads as %s', (count, label) => {
    expect(describeCount(count)).toBe(label);
  });
});
