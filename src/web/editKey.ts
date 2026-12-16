import { flush } from 'solid-js';

export interface EditableKeyEvent {
  readonly key: string;
  readonly keyCode: number;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly currentTarget: { blur?: () => void } | EventTarget | null;
  preventDefault(): void;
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
