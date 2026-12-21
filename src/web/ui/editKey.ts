import { flush } from 'solid-js';

export interface EditableKeyEvent {
  readonly key: string;
  readonly keyCode: number;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly currentTarget: { blur?: () => void } | EventTarget | null;
  preventDefault(): void;
}

export interface HistoryKeyEvent {
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly key: string;
  readonly target: unknown;
}

export function isEditableEventTarget(target: unknown): boolean {
  return (
    typeof Element !== 'undefined' &&
    target instanceof Element &&
    Boolean(target.closest('textarea,input,select,dialog,[contenteditable],[data-rich-editor]'))
  );
}

export function matchHistoryShortcut(event: HistoryKeyEvent): { redo: boolean } | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    !(event.metaKey || event.ctrlKey) ||
    event.key.toLowerCase() !== 'z' ||
    isEditableEventTarget(event.target)
  ) {
    return null;
  }
  return { redo: event.shiftKey };
}

export function editKey(event: EditableKeyEvent, cancel: () => void) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    cancel();
    flush();
  } else if (event.key !== 'Enter' || event.shiftKey) return;
  event.preventDefault();
  const target = event.currentTarget;
  if (target && 'blur' in target && typeof target.blur === 'function') {
    target.blur();
  }
}
