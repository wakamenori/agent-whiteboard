import { flush } from 'solid-js';

export function editKey(event: KeyboardEvent, cancel: () => void) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    cancel();
    flush();
  } else if (event.key !== 'Enter' || event.shiftKey) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).blur();
}
