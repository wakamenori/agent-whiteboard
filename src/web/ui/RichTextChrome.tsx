import { createSignal, For, Show } from 'solid-js';
import type { RichTextList } from '../../shared';
import type {
  InlineMarkName,
  RichTextActiveState,
  RichTextFormatActions,
  SelectionRange,
} from './richTextLayout';

export type { InlineMarkName, RichTextActiveState, RichTextFormatActions, SelectionRange };

export interface RecoveryNotice {
  readonly text: string;
  readonly primary: {
    readonly label: string;
    readonly accent: boolean;
    readonly onClick: () => void;
  };
  readonly secondary: { readonly label: string; readonly onClick: () => void };
}

type FormatBtn =
  | readonly ['mark', InlineMarkName, string, string, string]
  | readonly ['list', RichTextList, string, string, string]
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

const keepFocus = (e: PointerEvent) => e.preventDefault();

export function RecoveryBanner(props: { notice: () => RecoveryNotice | undefined }) {
  return (
    <Show when={props.notice()}>
      {(n) => (
        <div class="rich-banner" role="alert" data-rich-editor="banner">
          <span class="rich-banner-text">{n().text}</span>
          <div class="rich-banner-actions">
            <button
              type="button"
              class={n().primary.accent ? 'primary' : undefined}
              onPointerDown={keepFocus}
              onClick={n().primary.onClick}
            >
              {n().primary.label}
            </button>
            <button type="button" onPointerDown={keepFocus} onClick={n().secondary.onClick}>
              {n().secondary.label}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

export function FormatBar(props: {
  active: () => RichTextActiveState | undefined;
  getActions: () => RichTextFormatActions | undefined;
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
    if (refocus) props.getActions()?.focus();
  };

  const toggleLink = () => {
    if (linkOpen()) return closeLink();
    const actions = props.getActions();
    if (!actions) return;
    savedRange = actions.getSelectionRange();
    setLinkUrl(props.active()?.linkHref || 'https://');
    setLinkError('');
    setLinkOpen(true);
    requestAnimationFrame(() => {
      linkInput?.focus();
      linkInput?.select();
    });
  };

  const applyLink = (e: Event) => {
    e.preventDefault();
    const actions = props.getActions();
    if (!actions) return;
    if (!actions.setLink(linkUrl(), savedRange)) {
      setLinkError('Use http:// or https://');
    } else {
      closeLink(false);
    }
  };

  const pressed = (v: boolean | undefined) => (v ? 'true' : 'false');

  return (
    <div
      class={['rich-format-bar', props.inline ? 'inline' : 'panel floating']}
      role="toolbar"
      aria-label="Text formatting"
      data-rich-editor="toolbar"
    >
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
                    ? props.getActions()?.toggleMark(b[1])
                    : props.getActions()?.toggleList(b[1])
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
          onClick={() => props.getActions()?.clearFormatting()}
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
            onInput={(e) => {
              setLinkUrl(e.currentTarget.value);
              if (linkError()) setLinkError('');
            }}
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
              onClick={() => {
                props.getActions()?.unsetLink(savedRange);
                closeLink(false);
              }}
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
