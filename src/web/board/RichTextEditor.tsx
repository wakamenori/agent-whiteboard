import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { plainText, type BoxElement } from '../../shared';
import {
  FormatBar,
  RecoveryBanner,
  type RecoveryNotice,
  type RichTextActiveState,
} from '../ui/RichTextChrome';
import {
  measureCanvasMetrics,
  popoverStyle,
  requiredWorldHeight,
  type CanvasMetrics,
  type ScreenRect,
} from '../ui/richTextLayout';
import type { RichTextEditorHandle } from './richTextAdapter';
import type { ActiveEditingState, EditingSurface, Session } from './session';

let adapterPromise: Promise<typeof import('./richTextAdapter')> | undefined;
const loadAdapter = () => (adapterPromise ??= import('./richTextAdapter'));

export type RichTextEditTarget = Pick<
  Session,
  'updateEditDraft' | 'cancelEdit' | 'acceptRemoteEdit'
> & {
  commitEdit(advance?: boolean): boolean;
};

export interface RichTextEditorProps {
  readonly surface: EditingSurface;
  readonly editing: () => ActiveEditingState;
  readonly session: RichTextEditTarget;
  readonly onAdvance?: (id: string) => void;
  readonly commitOnEnter?: boolean;
  readonly element?: () => BoxElement | undefined;
  readonly view?: () => { x: number; y: number; zoom: number };
  readonly layoutZoom?: () => number;
  readonly getBoxEl?: () => HTMLElement | null;
  readonly previewHeight?: () => number | undefined;
  readonly onPreviewHeight?: (worldHeight: number | undefined) => void;
  readonly anchorRect?: () => ScreenRect | undefined;
}

function buildRecoveryNotice(
  editing: ActiveEditingState,
  copied: boolean,
  actions: {
    copyDraft: () => void;
    commit: () => void;
    cancel: () => void;
    loadLatest: () => void;
  },
): RecoveryNotice | undefined {
  if (editing.deletedRemotely) {
    return {
      text: 'Deleted elsewhere. Your draft is preserved.',
      primary: {
        label: copied ? 'Copied' : 'Copy text',
        accent: false,
        onClick: actions.copyDraft,
      },
      secondary: { label: 'Discard', onClick: actions.cancel },
    };
  }
  if (editing.remoteConflictText !== undefined) {
    return {
      text: editing.saveError
        ? `Updated elsewhere (${editing.saveError})`
        : 'Updated elsewhere while editing.',
      primary: { label: 'Keep mine', accent: true, onClick: actions.commit },
      secondary: { label: 'Load latest', onClick: actions.loadLatest },
    };
  }
  if (!editing.saveError) return undefined;
  return {
    text: `Save failed: ${editing.saveError}`,
    primary: { label: 'Retry', accent: true, onClick: actions.commit },
    secondary: { label: 'Discard', onClick: actions.cancel },
  };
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
        onEnter: props.commitOnEnter ? () => props.session.commitEdit() : undefined,
        onCommit: (ast) => {
          const id = props.editing().elementId;
          props.session.updateEditDraft(ast);
          if (props.session.commitEdit(true)) props.onAdvance?.(id);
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
  const [copied, setCopied] = createSignal(false);
  let mountEl: HTMLDivElement | undefined;
  let handle: RichTextEditorHandle | undefined;

  const syncLayout = () => {
    const box = props.getBoxEl?.();
    const el = props.element?.();
    const view = props.view?.();
    if (props.surface !== 'canvas' || !box || !el || !view) return;
    const next = measureCanvasMetrics(box, el, view.zoom);
    if (next) setMetrics(next);
  };
  const syncHeight = () => {
    const el = props.element?.();
    const view = props.view?.();
    const currentMetrics = metrics();
    if (props.surface === 'canvas' && mountEl && el && view && currentMetrics) {
      props.onPreviewHeight?.(requiredWorldHeight(mountEl, el, currentMetrics, view.zoom));
    }
  };
  createEffect(
    () =>
      props.surface === 'canvas'
        ? [props.element?.(), props.view?.(), props.layoutZoom?.(), props.previewHeight?.()]
        : undefined,
    () => {
      syncLayout();
      const frame = requestAnimationFrame(syncLayout);
      return () => cancelAnimationFrame(frame);
    },
  );
  attachEditorLifecycle(
    props,
    () => mountEl,
    (nextHandle) => {
      handle = nextHandle;
    },
    setActive,
    syncLayout,
    syncHeight,
  );

  const copyDraft = async () => {
    const text = plainText(props.editing().draftText);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      window.prompt('Copy draft text', text);
    }
  };
  const loadLatest = () => {
    const latest = props.editing().remoteConflictText;
    props.session.acceptRemoteEdit();
    if (latest !== undefined) {
      handle?.replaceDoc(latest);
      handle?.focus();
    }
  };
  const notice = () =>
    buildRecoveryNotice(props.editing(), copied(), {
      copyDraft: () => void copyDraft(),
      commit: () => props.session.commitEdit(),
      cancel: () => props.session.cancelEdit(),
      loadLatest,
    });
  const setMount = (el: HTMLDivElement) => {
    mountEl = el;
  };
  const banner = () => <RecoveryBanner notice={notice} />;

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
          <FormatBar active={active} getActions={() => handle} inline />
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
        <FormatBar active={active} getActions={() => handle} />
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
