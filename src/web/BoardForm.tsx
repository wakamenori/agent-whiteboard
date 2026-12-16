import { createSignal, onSettled, Show } from 'solid-js';
import { errorMessage } from './api';
import { Icon } from './icons';

export function BoardForm(props: {
  title?: string;
  project?: string;
  onSave: (title: string, project: string) => Promise<void>;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;
  let title!: HTMLInputElement;
  let project!: HTMLInputElement;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  onSettled(() => {
    dialog.showModal();
    title.focus();
    title.select();
  });
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!title.value.trim() || busy()) return;
    setBusy(true);
    try {
      await props.onSave(title.value.trim(), project.value.trim());
      dialog.close();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return <dialog ref={dialog} onClose={props.onClose} aria-labelledby="form-title">
    <form onSubmit={save}>
      <div class="row">
        <h2 id="form-title">{props.title === undefined ? 'New board' : 'Board details'}</h2>
        <button type="button" aria-label="Close" onClick={() => dialog.close()}><Icon name="close" /></button>
      </div>
      <label>Board title<input ref={title} value={props.title ?? ''} required pattern=".*\S.*" placeholder="Untitled board" /></label>
      <label>Project <span class="muted">(optional)</span><input ref={project} value={props.project ?? ''} placeholder="Project name" /></label>
      <Show when={error()}><div role="alert">{error()}</div></Show>
      <div class="actions">
        <button type="button" onClick={() => dialog.close()}>Cancel</button>
        <button type="submit" class="primary" disabled={busy()}>{props.title === undefined ? 'Create board' : 'Save changes'}</button>
      </div>
    </form>
  </dialog>;
}
