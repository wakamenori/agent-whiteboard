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
} from 'prosemirror-model';
import { liftListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { AllSelection, EditorState, TextSelection, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import {
  normalizeRichText,
  SafeHrefSchema,
  type RichText,
  type RichTextBlock,
  type RichTextList,
  type RichTextRun,
  type RichTextStyledRun,
} from '../../shared';

export type InlineMarkName = 'bold' | 'italic' | 'strike' | 'code';
export type SelectionRange = { readonly from: number; readonly to: number };
export type RichTextActiveState = Record<
  InlineMarkName | 'link' | 'bullet' | 'ordered' | 'hasSelection',
  boolean
> & { readonly linkHref: string };

export interface RichTextEditorOptions {
  readonly mount: HTMLElement;
  readonly initialValue: RichText;
  readonly onUpdate?: (ast: RichText, active: RichTextActiveState) => void;
  readonly onCommit?: (ast: RichText) => void;
  readonly onCancel?: () => void;
  readonly onBlur?: (event: FocusEvent) => void;
  readonly onCompositionEnd?: () => void;
}
export type RichTextEditorHandle = ReturnType<typeof createRichTextEditor>;

function parseSafeHref(raw: string | null | undefined): string | null {
  const parsed = raw ? SafeHrefSchema.safeParse(raw.trim()) : null;
  return parsed?.success ? parsed.data : null;
}

const tag = (t: string) => ({ tag: t });
const block = (content: string, el: string, defining = false) => ({
  content,
  defining,
  parseDOM: [tag(el)],
  toDOM: () => [el, 0] as const,
});
const INLINE_MARK_SPEC = (el: string, tags: string[]) => ({
  excludes: 'code',
  parseDOM: tags.map(tag),
  toDOM: () => [el, 0] as const,
});
const boldAttrs = (n: Node | string) =>
  n instanceof HTMLElement && n.style.fontWeight !== 'normal' ? null : false;
const linkAttrs = (n: Node | string) => {
  const href = n instanceof HTMLElement ? parseSafeHref(n.getAttribute('href')) : null;
  return href ? { href } : false;
};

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
    bold: {
      excludes: 'code',
      parseDOM: [tag('strong'), { tag: 'b', getAttrs: boldAttrs }],
      toDOM: () => ['strong', 0] as const,
    },
    italic: INLINE_MARK_SPEC('em', ['em', 'i']),
    strike: INLINE_MARK_SPEC('s', ['s', 'del', 'strike']),
    code: { excludes: '_', parseDOM: [tag('code')], toDOM: () => ['code', 0] as const },
    link: {
      attrs: { href: {} },
      inclusive: false,
      excludes: 'code',
      parseDOM: [{ tag: 'a[href]', getAttrs: linkAttrs }],
      toDOM: (m) => [
        'a',
        { href: String(m.attrs.href ?? ''), rel: 'noopener noreferrer', target: '_blank' },
        0,
      ],
    },
  },
});

const N = pmSchema.nodes as Record<
  'doc' | 'paragraph' | 'bullet_list' | 'ordered_list' | 'list_item' | 'hard_break',
  NodeType
>;
const M = pmSchema.marks as Record<'bold' | 'italic' | 'strike' | 'code' | 'link', MarkType>;

function styledRunMarks(run: RichTextStyledRun): Mark[] {
  if (run.code) return [M.code.create()];
  const marks: Mark[] = [];
  if (run.bold) marks.push(M.bold.create());
  if (run.italic) marks.push(M.italic.create());
  if (run.strike) marks.push(M.strike.create());
  const href = parseSafeHref(run.href);
  if (href) marks.push(M.link.create({ href }));
  return marks;
}

function runsToPmInline(runs: readonly RichTextRun[]): PmNode[] {
  const out: PmNode[] = [];
  for (const run of runs) {
    if (typeof run === 'string') {
      if (run) out.push(pmSchema.text(run));
    } else if ('br' in run) out.push(N.hard_break.create());
    else if (run.text) out.push(pmSchema.text(run.text, styledRunMarks(run)));
  }
  return out;
}

export function astToPmDoc(value: RichText): PmNode {
  const blocks: readonly RichTextBlock[] =
    typeof value === 'string'
      ? value.split(/\r\n|\r|\n/).map((line) => ({ runs: line ? [line] : [] }))
      : value.length > 0
        ? value
        : [{ runs: [] }];
  const top: PmNode[] = [];
  for (let i = 0; i < blocks.length;) {
    const curBlock = blocks[i];
    if (!curBlock) break;
    if (!curBlock.list) {
      top.push(N.paragraph.create(null, runsToPmInline(curBlock.runs)));
      i += 1;
      continue;
    }
    const kind = curBlock.list;
    const items: PmNode[] = [];
    for (let cur = blocks[i]; cur?.list === kind; i += 1, cur = blocks[i]) {
      items.push(N.list_item.create(null, [N.paragraph.create(null, runsToPmInline(cur.runs))]));
    }
    top.push((kind === 'bullet' ? N.bullet_list : N.ordered_list).create(null, items));
  }
  return N.doc.create(null, top);
}

function pmTextNodeToRun(text: string, marks: readonly Mark[]): RichTextRun {
  if (M.code.isInSet(marks)) return { text, code: true };
  const s: RichTextStyledRun = { text };
  if (M.bold.isInSet(marks)) s.bold = true;
  if (M.italic.isInSet(marks)) s.italic = true;
  if (M.strike.isInSet(marks)) s.strike = true;
  const linkMark = M.link.isInSet(marks);
  const href = linkMark ? parseSafeHref(String(linkMark.attrs.href ?? '')) : null;
  if (href) s.href = href;
  return s.bold || s.italic || s.strike || s.href ? s : text;
}

function pmInlineToRuns(para: PmNode): RichTextRun[] {
  const runs: RichTextRun[] = [];
  para.forEach((child) => {
    if (child.type === N.hard_break) runs.push({ br: true });
    else if (child.isText && child.text) runs.push(pmTextNodeToRun(child.text, child.marks));
  });
  return runs;
}

export function pmDocToAst(doc: PmNode): RichText {
  const blocks: RichTextBlock[] = [];
  doc.forEach((child) => {
    if (child.type === N.paragraph) blocks.push({ runs: pmInlineToRuns(child) });
    else if (child.type === N.bullet_list || child.type === N.ordered_list) {
      const list: RichTextList = child.type === N.bullet_list ? 'bullet' : 'ordered';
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
  const listType = kind === 'bullet' ? N.bullet_list : N.ordered_list;
  const otherType = kind === 'bullet' ? N.ordered_list : N.bullet_list;
  return (state, dispatch) => {
    if (isInList(state, listType)) return liftListItem(N.list_item)(state, dispatch);
    if (!isInList(state, otherType)) return wrapInList(listType)(state, dispatch);
    let next = state;
    const lifted = liftListItem(N.list_item)(next, (tr) => {
      dispatch?.(tr);
      next = next.apply(tr);
    });
    return lifted && wrapInList(listType)(next, dispatch);
  };
}

export const hardBreakCommand: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView());
  return true;
};

export const enterInListCommand: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.depth < 2 || $from.node($from.depth - 1).type !== N.list_item) return false;
  return ($from.parent.content.size === 0 ? liftListItem : splitListItem)(N.list_item)(
    state,
    dispatch,
  );
};

function findLinkRangeAroundPos(state: EditorState, pos: number): SelectionRange | null {
  const $pos = state.doc.resolve(pos);
  let from = -1;
  let to = -1;
  state.doc.nodesBetween($pos.start(), $pos.end(), (node, start) => {
    if (!node.isText || !M.link.isInSet(node.marks)) return;
    const end = start + node.nodeSize;
    if (pos >= start && pos <= end)
      [from, to] = [from < 0 ? start : Math.min(from, start), Math.max(to, end)];
    else if (to === start) to = end;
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
    const mark = M.link.create({ href });
    const { from, to, target } = resolveTarget(state, explicitRange);
    let tr = state.tr;
    if (target) {
      tr = tr.removeMark(target.from, target.to, M.code).addMark(target.from, target.to, mark);
      tr = tr.setSelection(
        TextSelection.create(tr.doc, from < to ? target.from : target.to, target.to),
      );
    } else {
      tr = tr.insert(from, pmSchema.text(href, [mark]));
      tr = tr.setSelection(TextSelection.create(tr.doc, from + href.length));
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

export function unsetLinkCommand(explicitRange?: SelectionRange): Command {
  return (state, dispatch) => {
    const { target } = resolveTarget(state, explicitRange);
    const tr = target ? state.tr.removeMark(target.from, target.to, M.link) : state.tr;
    dispatch?.(tr.removeStoredMark(M.link));
    return true;
  };
}

export const clearFormattingCommand: Command = (state, dispatch) => {
  const { from, to, empty } = state.selection;
  let tr = state.tr;
  if (!empty) for (const m of Object.values(M)) tr = tr.removeMark(from, to, m);
  tr = tr.setStoredMarks([]);
  let next = state;
  if (tr.docChanged || tr.storedMarksSet) {
    dispatch?.(tr);
    next = state.apply(tr);
  }
  if (isInList(next, N.bullet_list) || isInList(next, N.ordered_list)) {
    liftListItem(N.list_item)(next, dispatch);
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
      .filter((m) => m.type !== M.code);
    const base = markType === M.code ? [markType.create()] : markType.create().addToSet(prev);
    return state.tr
      .delete(start, end)
      .insert(start, pmSchema.text(text, base))
      .removeStoredMark(markType);
  });
}

export function buildRichTextInputRules() {
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*([-*])\s$/, N.bullet_list),
      wrappingInputRule(/^\s*(\d+)\.\s$/, N.ordered_list),
      makeMarkInputRule(/\*\*([^*]+)\*\*$/, M.bold),
      makeMarkInputRule(/(?<!\*)\*([^*]+)\*$/, M.italic),
      makeMarkInputRule(/`([^`]+)`$/, M.code),
      makeMarkInputRule(/~~([^~]+)~~$/, M.strike),
    ],
  });
}

export function computeActiveState(state: EditorState): RichTextActiveState {
  const { from, to, $from, empty } = state.selection;
  const active = state.storedMarks ?? $from.marks();
  const has = (mt: MarkType) =>
    empty ? Boolean(mt.isInSet(active)) : state.doc.rangeHasMark(from, to, mt);
  const readHref = (marks: readonly Mark[]) => {
    const f = M.link.isInSet(marks);
    return f && typeof f.attrs.href === 'string' ? f.attrs.href : '';
  };
  let linkHref = empty ? readHref(active) : '';
  if (!empty) state.doc.nodesBetween(from, to, (n) => !(linkHref ||= readHref(n.marks)));
  return {
    bold: has(M.bold),
    italic: has(M.italic),
    strike: has(M.strike),
    code: has(M.code),
    link: has(M.link),
    linkHref,
    bullet: isInList(state, N.bullet_list),
    ordered: isInList(state, N.ordered_list),
    hasSelection: !empty,
  };
}

export function createRichTextState(
  initialValue: RichText,
  callbacks?: { onCommit?: (state: EditorState) => void; onCancel?: () => void },
): EditorState {
  const keys = keymap({
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-y': redo,
    'Mod-b': toggleMark(M.bold),
    'Mod-i': toggleMark(M.italic),
    'Mod-Shift-x': toggleMark(M.strike),
    'Mod-e': toggleMark(M.code),
    'Shift-Enter': hardBreakCommand,
    Enter: enterInListCommand,
    'Mod-Enter': (s) => (callbacks?.onCommit?.(s), true),
    Escape: () => (callbacks?.onCancel?.(), true),
  });
  const doc = astToPmDoc(initialValue);
  return EditorState.create({
    doc,
    selection: TextSelection.atEnd(doc),
    plugins: [history(), buildRichTextInputRules(), keys, keymap(baseKeymap)],
  });
}

export function createRichTextEditor(options: RichTextEditorOptions) {
  const state = createRichTextState(options.initialValue, {
    onCommit: (s) => options.onCommit?.(pmDocToAst(s.doc)),
    onCancel: () => options.onCancel?.(),
  });
  const view = new EditorView(options.mount, {
    state,
    handleKeyDown: (v, e) => Boolean(v.composing || e.isComposing || e.keyCode === 229),
    handleDOMEvents: {
      blur: (_v, e) => (options.onBlur?.(e), false),
      compositionend: () => (options.onCompositionEnd?.(), false),
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      view.updateState(next);
      options.onUpdate?.(pmDocToAst(next.doc), computeActiveState(next));
    },
  });
  const run = (cmd: Command) => {
    const ok = cmd(view.state, view.dispatch);
    if (ok) view.focus();
    return ok;
  };
  return {
    view,
    getAst: () => pmDocToAst(view.state.doc),
    replaceDoc(value: RichText) {
      const doc = astToPmDoc(value);
      const plugins = view.state.plugins;
      const next = EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins });
      view.updateState(next);
      options.onUpdate?.(pmDocToAst(next.doc), computeActiveState(next));
    },
    focus(selectAll = false) {
      if (selectAll) view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
      view.focus();
    },
    toggleMark: (name: InlineMarkName) => void run(toggleMark(M[name])),
    toggleList: (kind: RichTextList) => void run(toggleListCommand(kind)),
    setLink: (href: string, range?: SelectionRange) => run(setLinkCommand(href, range)),
    unsetLink: (range?: SelectionRange) => void run(unsetLinkCommand(range)),
    clearFormatting: () => void run(clearFormattingCommand),
    getSelectionRange: (): SelectionRange => ({
      from: view.state.selection.from,
      to: view.state.selection.to,
    }),
    activeState: () => computeActiveState(view.state),
    isComposing: () => view.composing,
    destroy: () => view.destroy(),
  };
}
