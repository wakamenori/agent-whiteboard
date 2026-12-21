import { baseKeymap, toggleMark } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { InputRule, inputRules, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import {
  Schema,
  type Mark,
  type MarkType,
  type Node as PmNode,
  type NodeType,
  type TagParseRule,
} from 'prosemirror-model';
import { liftListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { AllSelection, EditorState, TextSelection, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import {
  groupRichTextBlocks,
  normalizeRichText,
  parseSafeHref,
  type RichText,
  type RichTextBlock,
  type RichTextList,
  type RichTextRun,
  type RichTextStyledRun,
} from '../../shared';
import type { InlineMarkName, RichTextActiveState, SelectionRange } from '../ui/richTextLayout';

export type { InlineMarkName, RichTextActiveState, SelectionRange };

export interface RichTextEditorOptions {
  readonly mount: HTMLElement;
  readonly initialValue: RichText;
  readonly onUpdate?: (ast: RichText, active: RichTextActiveState) => void;
  readonly onEnter?: () => void;
  readonly onCommit?: (ast: RichText) => void;
  readonly onCancel?: () => void;
  readonly onBlur?: (event: FocusEvent) => void;
  readonly onCompositionEnd?: () => void;
}
export type RichTextEditorHandle = ReturnType<typeof createRichTextEditor>;

const tag = (t: string) => ({ tag: t });
const block = (content: string, el: string, defining = false) => ({
  content,
  defining,
  parseDOM: [tag(el)],
  toDOM: () => [el, 0] as const,
});
const inlineMark = (el: string, parseDOM: TagParseRule[]) => ({
  excludes: 'code',
  parseDOM,
  toDOM: () => [el, 0] as const,
});

export const pmSchema = new Schema({
  nodes: {
    doc: { content: '(paragraph | bullet_list | ordered_list)+' },
    paragraph: block('inline*', 'p'),
    bullet_list: block('list_item+', 'ul'),
    ordered_list: block('list_item+', 'ol'),
    list_item: block('paragraph', 'li', true),
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [tag('br')],
      toDOM: () => ['br'] as const,
    },
  },
  marks: {
    bold: inlineMark('strong', [
      tag('strong'),
      {
        tag: 'b',
        getAttrs: (n) =>
          n instanceof HTMLElement && n.style.fontWeight !== 'normal' ? null : false,
      },
    ]),
    italic: inlineMark('em', [tag('em'), tag('i')]),
    strike: inlineMark('s', [tag('s'), tag('del'), tag('strike')]),
    code: { excludes: '_', parseDOM: [tag('code')], toDOM: () => ['code', 0] as const },
    link: {
      attrs: { href: {} },
      inclusive: false,
      excludes: 'code',
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (n) => {
            const href = n instanceof HTMLElement ? parseSafeHref(n.getAttribute('href')) : null;
            return href ? { href } : false;
          },
        },
      ],
      toDOM: (m) => [
        'a',
        { href: String(m.attrs.href ?? ''), rel: 'noopener noreferrer', target: '_blank' },
        0,
      ],
    },
  },
});

const pmNodes = pmSchema.nodes as Record<
  'doc' | 'paragraph' | 'bullet_list' | 'ordered_list' | 'list_item' | 'hard_break',
  NodeType
>;
const pmMarks = pmSchema.marks as Record<'bold' | 'italic' | 'strike' | 'code' | 'link', MarkType>;

const SIMPLE_MARKS = ['bold', 'italic', 'strike'] as const;

function styledRunMarks(run: RichTextStyledRun): Mark[] {
  if (run.code) return [pmMarks.code.create()];
  const marks: Mark[] = [];
  for (const key of SIMPLE_MARKS) if (run[key]) marks.push(pmMarks[key].create());
  const href = parseSafeHref(run.href);
  if (href) marks.push(pmMarks.link.create({ href }));
  return marks;
}

function runsToPmInline(runs: readonly RichTextRun[]): PmNode[] {
  const out: PmNode[] = [];
  for (const run of runs) {
    if (typeof run === 'string') {
      if (run) out.push(pmSchema.text(run));
    } else if ('br' in run) out.push(pmNodes.hard_break.create());
    else if (run.text) out.push(pmSchema.text(run.text, styledRunMarks(run)));
  }
  return out;
}

export function astToPmDoc(value: RichText): PmNode {
  const toPara = (b: RichTextBlock) => pmNodes.paragraph.create(null, runsToPmInline(b.runs));
  const top = groupRichTextBlocks(value).map((group) =>
    group.kind === 'paragraph'
      ? toPara(group.block)
      : (group.kind === 'bullet' ? pmNodes.bullet_list : pmNodes.ordered_list).create(
          null,
          group.blocks.map((b) => pmNodes.list_item.create(null, [toPara(b)])),
        ),
  );
  return pmNodes.doc.create(null, top);
}

function pmTextNodeToRun(text: string, marks: readonly Mark[]): RichTextRun {
  if (pmMarks.code.isInSet(marks)) return { text, code: true };
  const styled: RichTextStyledRun = { text };
  for (const key of SIMPLE_MARKS) if (pmMarks[key].isInSet(marks)) styled[key] = true;
  const linkMark = pmMarks.link.isInSet(marks);
  const href = linkMark ? parseSafeHref(String(linkMark.attrs.href ?? '')) : null;
  if (href) styled.href = href;
  return styled.bold || styled.italic || styled.strike || styled.href ? styled : text;
}

function pmInlineToRuns(para: PmNode): RichTextRun[] {
  const runs: RichTextRun[] = [];
  para.forEach((child) => {
    if (child.type === pmNodes.hard_break) runs.push({ br: true });
    else if (child.isText && child.text) runs.push(pmTextNodeToRun(child.text, child.marks));
  });
  return runs;
}

export function pmDocToAst(doc: PmNode): RichText {
  const blocks: RichTextBlock[] = [];
  doc.forEach((child) => {
    if (child.type === pmNodes.paragraph) blocks.push({ runs: pmInlineToRuns(child) });
    else if (child.type === pmNodes.bullet_list || child.type === pmNodes.ordered_list) {
      const list: RichTextList = child.type === pmNodes.bullet_list ? 'bullet' : 'ordered';
      child.forEach((item) =>
        blocks.push({ list, runs: item.firstChild ? pmInlineToRuns(item.firstChild) : [] }),
      );
    }
  });
  return normalizeRichText(blocks);
}

function isInList(state: EditorState, listType: NodeType): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d -= 1) if ($from.node(d).type === listType) return true;
  return false;
}

export function toggleListCommand(kind: RichTextList): Command {
  const listType = kind === 'bullet' ? pmNodes.bullet_list : pmNodes.ordered_list;
  const otherType = kind === 'bullet' ? pmNodes.ordered_list : pmNodes.bullet_list;
  return (state, dispatch) => {
    if (isInList(state, listType)) return liftListItem(pmNodes.list_item)(state, dispatch);
    if (!isInList(state, otherType)) return wrapInList(listType)(state, dispatch);
    let next = state;
    const lifted = liftListItem(pmNodes.list_item)(next, (tr) => {
      dispatch?.(tr);
      next = next.apply(tr);
    });
    return lifted && wrapInList(listType)(next, dispatch);
  };
}

export const hardBreakCommand: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(pmNodes.hard_break.create()).scrollIntoView());
  return true;
};

export const enterInListCommand: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.depth < 2 || $from.node($from.depth - 1).type !== pmNodes.list_item) return false;
  return ($from.parent.content.size === 0 ? liftListItem : splitListItem)(pmNodes.list_item)(
    state,
    dispatch,
  );
};

function findLinkRangeAroundPos(state: EditorState, pos: number): SelectionRange | null {
  const $pos = state.doc.resolve(pos);
  let from = -1;
  let to = -1;
  state.doc.nodesBetween($pos.start(), $pos.end(), (node, start) => {
    if (!node.isText || !pmMarks.link.isInSet(node.marks)) return;
    const end = start + node.nodeSize;
    if (pos >= start && pos <= end) {
      from = from < 0 ? start : Math.min(from, start);
      to = Math.max(to, end);
    } else if (to === start) to = end;
  });
  return from >= 0 ? { from, to } : null;
}

function resolveTarget(state: EditorState, explicit?: SelectionRange) {
  const max = state.doc.content.size;
  const from = explicit ? Math.max(0, Math.min(explicit.from, max)) : state.selection.from;
  const to = explicit ? Math.max(from, Math.min(explicit.to, max)) : state.selection.to;
  return { from, to, target: from < to ? { from, to } : findLinkRangeAroundPos(state, from) };
}

export function setLinkCommand(rawHref: string, explicitRange?: SelectionRange): Command {
  return (state, dispatch) => {
    const href = parseSafeHref(rawHref);
    if (!href) return false;
    const mark = pmMarks.link.create({ href });
    const { from, to, target } = resolveTarget(state, explicitRange);
    let tr = state.tr;
    if (target) {
      tr = tr
        .removeMark(target.from, target.to, pmMarks.code)
        .addMark(target.from, target.to, mark)
        .setSelection(TextSelection.create(tr.doc, from < to ? target.from : target.to, target.to));
    } else {
      tr = tr
        .insert(from, pmSchema.text(href, [mark]))
        .setSelection(TextSelection.create(tr.doc, from + href.length));
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

export function unsetLinkCommand(explicitRange?: SelectionRange): Command {
  return (state, dispatch) => {
    const { target } = resolveTarget(state, explicitRange);
    const tr = target ? state.tr.removeMark(target.from, target.to, pmMarks.link) : state.tr;
    dispatch?.(tr.removeStoredMark(pmMarks.link));
    return true;
  };
}

export const clearFormattingCommand: Command = (state, dispatch) => {
  const { from, to, empty } = state.selection;
  let tr = state.tr;
  if (!empty) for (const m of Object.values(pmMarks)) tr = tr.removeMark(from, to, m);
  tr = tr.setStoredMarks([]);
  let next = state;
  if (tr.docChanged || tr.storedMarksSet) {
    dispatch?.(tr);
    next = state.apply(tr);
  }
  if (isInList(next, pmNodes.bullet_list) || isInList(next, pmNodes.ordered_list)) {
    liftListItem(pmNodes.list_item)(next, dispatch);
  }
  return true;
};

function makeMarkInputRule(regex: RegExp, markType: MarkType): InputRule {
  return new InputRule(regex, (state, match, start, end) => {
    const text = match[1];
    if (!text) return null;
    const prev = state.doc
      .resolve(start)
      .marks()
      .filter((m) => m.type !== pmMarks.code);
    const base = markType === pmMarks.code ? [markType.create()] : markType.create().addToSet(prev);
    return state.tr
      .delete(start, end)
      .insert(start, pmSchema.text(text, base))
      .removeStoredMark(markType);
  });
}

export function buildRichTextInputRules() {
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*([-*])\s$/, pmNodes.bullet_list),
      wrappingInputRule(/^\s*(\d+)\.\s$/, pmNodes.ordered_list),
      makeMarkInputRule(/\*\*([^*]+)\*\*$/, pmMarks.bold),
      makeMarkInputRule(/(?<!\*)\*([^*]+)\*$/, pmMarks.italic),
      makeMarkInputRule(/`([^`]+)`$/, pmMarks.code),
      makeMarkInputRule(/~~([^~]+)~~$/, pmMarks.strike),
    ],
  });
}

export function computeActiveState(state: EditorState): RichTextActiveState {
  const { from, to, $from, empty } = state.selection;
  const active = state.storedMarks ?? $from.marks();
  const has = (mt: MarkType) =>
    empty ? Boolean(mt.isInSet(active)) : state.doc.rangeHasMark(from, to, mt);
  const readHref = (marks: readonly Mark[]) => {
    const link = pmMarks.link.isInSet(marks);
    return link && typeof link.attrs.href === 'string' ? link.attrs.href : '';
  };
  let linkHref = empty ? readHref(active) : '';
  if (!empty) state.doc.nodesBetween(from, to, (node) => !(linkHref ||= readHref(node.marks)));
  return {
    bold: has(pmMarks.bold),
    italic: has(pmMarks.italic),
    strike: has(pmMarks.strike),
    code: has(pmMarks.code),
    link: has(pmMarks.link),
    linkHref,
    bullet: isInList(state, pmNodes.bullet_list),
    ordered: isInList(state, pmNodes.ordered_list),
    hasSelection: !empty,
  };
}

const consumeKey =
  (fn?: (s: EditorState) => void): Command =>
  (s) => {
    fn?.(s);
    return true;
  };

const createStateAtEnd = (doc: PmNode, plugins: EditorState['plugins']) =>
  EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins });

export function createRichTextState(
  initialValue: RichText,
  callbacks?: Pick<RichTextEditorOptions, 'onCommit' | 'onEnter' | 'onCancel'>,
): EditorState {
  const commit = consumeKey((s) => callbacks?.onCommit?.(pmDocToAst(s.doc)));
  const keys = keymap({
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-y': redo,
    'Mod-b': toggleMark(pmMarks.bold),
    'Mod-i': toggleMark(pmMarks.italic),
    'Mod-Shift-x': toggleMark(pmMarks.strike),
    'Mod-e': toggleMark(pmMarks.code),
    'Shift-Enter': hardBreakCommand,
    Enter: (state, dispatch) =>
      enterInListCommand(state, dispatch) ||
      (callbacks?.onEnter ? consumeKey(callbacks.onEnter)(state) : false),
    'Ctrl-Enter': commit,
    'Meta-Enter': commit,
    Escape: consumeKey(callbacks?.onCancel),
  });
  return createStateAtEnd(astToPmDoc(initialValue), [
    history(),
    buildRichTextInputRules(),
    keys,
    keymap(baseKeymap),
  ]);
}

function passiveDom<E>(fn?: (e: E) => void) {
  return (_view: EditorView, event: E) => {
    fn?.(event);
    return false;
  };
}

export function createRichTextEditor(options: RichTextEditorOptions) {
  const state = createRichTextState(options.initialValue, options);
  const notifyUpdate = (next: EditorState) =>
    options.onUpdate?.(pmDocToAst(next.doc), computeActiveState(next));
  const view = new EditorView(options.mount, {
    state,
    handleKeyDown: (v, e) => Boolean(v.composing || e.isComposing || e.keyCode === 229),
    handleDOMEvents: {
      blur: passiveDom(options.onBlur),
      compositionend: passiveDom(options.onCompositionEnd),
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      view.updateState(next);
      notifyUpdate(next);
    },
  });
  const run = (cmd: Command) => {
    const ok = cmd(view.state, view.dispatch);
    if (ok) view.focus();
    return ok;
  };
  return {
    view,
    replaceDoc(value: RichText) {
      const next = createStateAtEnd(astToPmDoc(value), view.state.plugins);
      view.updateState(next);
      notifyUpdate(next);
    },
    focus(selectAll = false) {
      if (selectAll) view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
      view.focus();
    },
    toggleMark: (name: InlineMarkName) => void run(toggleMark(pmMarks[name])),
    toggleList: (kind: RichTextList) => void run(toggleListCommand(kind)),
    setLink: (href: string, range?: SelectionRange) => run(setLinkCommand(href, range)),
    unsetLink: (range?: SelectionRange) => void run(unsetLinkCommand(range)),
    clearFormatting: () => void run(clearFormattingCommand),
    getSelectionRange: (): SelectionRange => view.state.selection,
    activeState: () => computeActiveState(view.state),
    isComposing: () => view.composing,
    destroy: () => view.destroy(),
  };
}
