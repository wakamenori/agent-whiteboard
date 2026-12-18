import { createEffect, createSignal, For, onSettled, Show } from 'solid-js';
import { plainText, type BoxElement } from '../../shared';
import {
  measureCanvasMetrics,
  popoverStyle,
  requiredWorldHeight,
  type CanvasMetrics,
  type ScreenRect,
} from '../ui/richTextLayout';
import type {
  InlineMarkName,
  RichTextActiveState,
  RichTextEditorHandle,
  SelectionRange,
} from './richTextAdapter';
import type { ActiveEditingState, EditingSurface, Session } from './session';

let adapterPromise: Promise<typeof import('./richTextAdapter')> | undefined;
const loadAdapter = () => (adapterPromise ??= import('./richTextAdapter'));

type FormatBtn =
  | readonly ['mark', InlineMarkName, string, string, string]
  | readonly ['list', 'bullet' | 'ordered', string, string, string]
  | readonly ['sep'];

const FORMAT_BTNS: readonly FormatBtn[] = [
  ['mark', 'bold', 'Bold', 'Bold (⌘/Ctrl B)', 'B'],
  ['mark', 'italic', 'Italic', 'Italic (⌘/Ctrl I)', 'I'],
  ['mark', 'strike', 'Strikethrough', 'Strikethrough (⌘/Ctrl ⇧X)', 'S'],
  ['mark', 'code', 'Inline code', 'Inline code (⌘/Ctrl E)', '</>'],
  ['sep'],
  ['list', 'bullet', 'Bullet list', 'Bullet list', '•'],
  ['list', 'ordered', 'Ordered list', 'Ordered list', '1.'],
];

export interface RichTextEditorProps {
  readonly surface: EditingSurface;
  readonly editing: () => ActiveEditingState;
  readonly session: Session;
  readonly element?: () => BoxElement | undefined;
  readonly view?: () => { x: number; y: number; zoom: number };
  readonly getBoxEl?: () => HTMLElement | null;
  readonly previewHeight?: () => number | undefined;
  readonly onPreviewHeight?: (worldHeight: number | undefined) => void;
  readonly anchorRect?: () => ScreenRect | undefined;
}

const keepFocus = (e: PointerEvent) => e.preventDefault();

function RecoveryBanner(props: {
  editing: () => ActiveEditingState;
  session: Session;
  onLoadLatest: () => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const copyDraft = async () => {
    const text = plainText(props.editing().draftText);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      window.prompt('Copy draft text', text);
    }
  };
  const notice = () => {
    const e = props.editing();
    if (e.deletedRemotely) {
      return {
        text: 'Deleted elsewhere. Your draft is preserved.',
        a: [copied() ? 'Copied' : 'Copy text', false, () => void copyDraft()] as const,
        b: ['Discard', () => props.session.cancelEdit()] as const,
      };
    }
    if (e.remoteConflictText !== undefined) {
      const text = e.saveError
        ? `Updated elsewhere (${e.saveError})`
        : 'Updated elsewhere while editing.';
      return {
        text,
        a: ['Keep mine', true, () => props.session.commitEdit()] as const,
        b: ['Load latest', props.onLoadLatest] as const,
      };
    }
    if (!e.saveError) return undefined;
    return {
      text: `Save failed: ${e.saveError}`,
      a: ['Retry', true, () => props.session.commitEdit()] as const,
      b: ['Discard', () => props.session.cancelEdit()] as const,
    };
  };
  return (
    <Show when={notice()}>
      {(n) => (
        <div class="rich-banner" role="alert" data-rich-editor="banner">
          <span class="rich-banner-text">{n().text}</span>
          <div class="rich-banner-actions">
            <button
              type="button"
              class={n().a[1] ? 'primary' : undefined}
              onPointerDown={keepFocus}
              onClick={n().a[2]}
            >
              {n().a[0]}
            </button>
            <button type="button" onPointerDown={keepFocus} onClick={n().b[1]}>
              {n().b[0]}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

function FormatBar(props: {
  active: () => RichTextActiveState | undefined;
  getHandle: () => RichTextEditorHandle | undefined;
  inline?: boolean;
}) {
  const [linkOpen, setLinkOpen] = createSignal(false);
  const [linkUrl, setLinkUrl] = createSignal('');
  const [linkError, setLinkError] = createSignal('');
  let savedRange: SelectionRange | undefined;
  let linkInput: HTMLInputElement | undefined;
  const closeLink = (refocus = true) => {
    setLinkOpen(false);
    setLinkError('');
    if (refocus) props.getHandle()?.focus();
  };
  const toggleLink = () => {
    if (linkOpen()) return closeLink();
    const h = props.getHandle();
    if (!h) return;
    savedRange = h.getSelectionRange();
    setLinkUrl(props.active()?.linkHref || 'https://');
    setLinkError('');
    setLinkOpen(true);
    requestAnimationFrame(() => (linkInput?.focus(), linkInput?.select()));
  };
  const applyLink = (e: Event) => {
    e.preventDefault();
    const h = props.getHandle();
    if (!h) return;
    if (!h.setLink(linkUrl(), savedRange)) setLinkError('Use http:// or https://');
    else closeLink(false);
  };
  const barClass = () => ['rich-format-bar', props.inline ? 'inline' : 'panel floating'];
  const pressed = (v: boolean | undefined) => (v ? 'true' : 'false');
  return (
    <div class={barClass()} role="toolbar" aria-label="Text formatting" data-rich-editor="toolbar">
      <div class="rich-format-row">
        <For each={FORMAT_BTNS}>
          {(b) =>
            b[0] === 'sep' ? (
              <span class="divider" />
            ) : (
              <button
                type="button"
                title={b[3]}
                aria-label={b[2]}
                aria-pressed={pressed(props.active()?.[b[1]])}
                onPointerDown={keepFocus}
                onClick={() =>
                  b[0] === 'mark'
                    ? props.getHandle()?.toggleMark(b[1])
                    : props.getHandle()?.toggleList(b[1])
                }
              >
                {b[4]}
              </button>
            )
          }
        </For>
        <span class="divider" />
        <button
          type="button"
          title="Link"
          aria-label="Link"
          aria-pressed={pressed(props.active()?.link || linkOpen())}
          onPointerDown={keepFocus}
          onClick={toggleLink}
        >
          Link
        </button>
        <button
          type="button"
          title="Clear formatting"
          aria-label="Clear formatting"
          onPointerDown={keepFocus}
          onClick={() => props.getHandle()?.clearFormatting()}
        >
          Clear
        </button>
      </div>
      <Show when={linkOpen()}>
        <form class="rich-link-form" onSubmit={applyLink}>
          <input
            ref={(el) => (linkInput = el)}
            type="url"
            aria-label="Link URL"
            placeholder="https://example.com"
            value={linkUrl()}
            onInput={(e) => (setLinkUrl(e.currentTarget.value), linkError() && setLinkError(''))}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              closeLink();
            }}
          />
          <button type="submit" class="primary">
            Apply
          </button>
          <Show when={props.active()?.link}>
            <button
              type="button"
              onClick={() => (props.getHandle()?.unsetLink(savedRange), closeLink(false))}
            >
              Remove
            </button>
          </Show>
          <Show when={linkError()}>{(err) => <small class="rich-link-error">{err()}</small>}</Show>
        </form>
      </Show>
    </div>
  );
}

function attachEditorLifecycle(
  props: RichTextEditorProps,
  getMount: () => HTMLDivElement | undefined,
  setHandle: (next: RichTextEditorHandle | undefined) => void,
  setActive: (next: RichTextActiveState) => void,
  syncLayout: () => void,
  syncHeight: () => void,
) {
  onSettled(() => {
    let alive = true;
    let current: RichTextEditorHandle | undefined;
    let commitAfterIme = false;
    const commitOutside = () => {
      const e = props.editing();
      if (e.deletedRemotely || e.remoteConflictText !== undefined || e.saveError) return;
      if (current?.isComposing()) commitAfterIme = true;
      else props.session.commitEdit();
    };
    const isInside = (t: EventTarget | null) =>
      t instanceof Element && Boolean(t.closest('[data-rich-editor]'));
    const onPointerDown = (e: PointerEvent) => {
      if (!isInside(e.target)) commitOutside();
    };
    syncLayout();
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', syncLayout);
    const mount = getMount();
    const ro =
      props.surface === 'canvas' && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncHeight)
        : undefined;
    if (ro && mount) ro.observe(mount);
    void loadAdapter().then((adapter) => {
      const target = getMount();
      if (!alive || !target) return;
      current = adapter.createRichTextEditor({
        mount: target,
        initialValue: props.editing().draftText,
        onUpdate: (ast, next) => {
          setActive(next);
          props.session.updateEditDraft(ast);
          syncHeight();
        },
        onCommit: (ast) => {
          props.session.updateEditDraft(ast);
          props.session.commitEdit();
        },
        onCancel: () => props.session.cancelEdit(),
        onBlur: (ev) => ev.relatedTarget && !isInside(ev.relatedTarget) && commitOutside(),
        onCompositionEnd: () => {
          if (!commitAfterIme) return;
          commitAfterIme = false;
          props.session.commitEdit();
        },
      });
      setHandle(current);
      setActive(current.activeState());
      current.focus();
      syncLayout();
      syncHeight();
    });
    return () => {
      alive = false;
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', syncLayout);
      ro?.disconnect();
      props.onPreviewHeight?.(undefined);
      current?.destroy();
      setHandle(undefined);
    };
  });
}

export function RichTextEditor(props: RichTextEditorProps) {
  const [active, setActive] = createSignal<RichTextActiveState>();
  const [metrics, setMetrics] = createSignal<CanvasMetrics>();
  let mountEl: HTMLDivElement | undefined;
  let handle: RichTextEditorHandle | undefined;
  const syncLayout = () => {
    const [box, el, view] = [props.getBoxEl?.(), props.element?.(), props.view?.()];
    if (props.surface !== 'canvas' || !box || !el || !view) return;
    const next = measureCanvasMetrics(box, el, view.zoom);
    if (next) setMetrics(next);
  };
  const syncHeight = () => {
    const [el, view, m] = [props.element?.(), props.view?.(), metrics()];
    if (props.surface === 'canvas' && mountEl && el && view && m) {
      props.onPreviewHeight?.(requiredWorldHeight(mountEl, el, m, view.zoom));
    }
  };
  createEffect(
    () =>
      props.surface === 'canvas'
        ? [props.element?.(), props.view?.(), props.previewHeight?.()]
        : undefined,
    () => {
      syncLayout();
      requestAnimationFrame(syncLayout);
    },
  );
  attachEditorLifecycle(
    props,
    () => mountEl,
    (n) => (handle = n),
    setActive,
    syncLayout,
    syncHeight,
  );
  const loadLatest = () => {
    const latest = props.editing().remoteConflictText;
    props.session.acceptRemoteEdit();
    if (latest !== undefined) {
      handle?.replaceDoc(latest);
      handle?.focus();
    }
  };
  const setMount = (el: HTMLDivElement) => (mountEl = el);
  const banner = () => (
    <RecoveryBanner editing={props.editing} session={props.session} onLoadLatest={loadLatest} />
  );
  return (
    <Show
      when={props.surface === 'canvas'}
      fallback={
        <div
          class="panel rich-editor-popover"
          data-rich-editor="popover"
          role="dialog"
          aria-label="Edit card text"
          style={popoverStyle(props.anchorRect?.())}
        >
          {banner()}
          <FormatBar active={active} getHandle={() => handle} inline />
          <div
            ref={setMount}
            class="rich-editor-mount rich-text popover-body"
            data-rich-editor="content"
          />
          <div class="rich-popover-footer">
            <span class="muted">⌘/Ctrl ↵ Save · Esc Cancel</span>
            <div class="rich-popover-actions">
              <button type="button" onClick={() => props.session.cancelEdit()}>
                Cancel
              </button>
              <button
                type="button"
                class="primary"
                disabled={Boolean(props.editing().deletedRemotely)}
                onClick={() => props.session.commitEdit()}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      }
    >
      <div
        class="rich-floating-chrome"
        data-rich-editor="chrome"
        style={metrics()?.bar ?? { display: 'none' }}
      >
        {banner()}
        <FormatBar active={active} getHandle={() => handle} />
      </div>
      <div
        class="rich-canvas-overlay"
        data-rich-editor="overlay"
        style={metrics()?.overlay ?? { visibility: 'hidden' }}
        onDblClick={(e) => e.stopPropagation()}
      >
        <div
          ref={setMount}
          class="rich-editor-mount rich-text"
          style={metrics()?.mount}
          data-rich-editor="content"
        />
      </div>
    </Show>
  );
}
