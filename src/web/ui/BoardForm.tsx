import { createSignal, onSettled, Show } from 'solid-js';
import { errorMessage } from './api';
import { Icon } from './icons';

export function BoardForm(props: {
  title?: string;
  project?: string;
  onSave: (title: string, project: string) => Promise<void>;
  onClose: () => void;
}) {
  let dialog: HTMLDialogElement | undefined;
  let titleInput: HTMLInputElement | undefined;
  let titleEdited = false;
  let projectEdited = false;
  const [titleDraft, setTitleDraft] = createSignal<string>((prev = '') =>
    titleEdited ? prev : (props.title ?? ''),
  );
  const [projectDraft, setProjectDraft] = createSignal<string>((prev = '') =>
    projectEdited ? prev : (props.project ?? ''),
  );
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  onSettled(() => {
    dialog?.showModal();
    titleInput?.focus();
    titleInput?.select();
  });
  async function save(event: SubmitEvent) {
    event.preventDefault();
    const trimmedTitle = titleDraft().trim();
    if (!trimmedTitle || busy()) return;
    setBusy(true);
    try {
      await props.onSave(trimmedTitle, projectDraft().trim());
      dialog?.close();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={(el) => {
        dialog = el;
      }}
      onClose={props.onClose}
      aria-labelledby="form-title"
    >
      <form onSubmit={save}>
        <div class="row">
          <h2 id="form-title">{props.title === undefined ? 'New board' : 'Board details'}</h2>
          <button type="button" aria-label="Close" onClick={() => dialog?.close()}>
            <Icon name="close" />
          </button>
        </div>
        <label>
          Board title
          <input
            ref={(el) => {
              titleInput = el;
            }}
            value={titleDraft()}
            onInput={(event) => {
              titleEdited = true;
              setTitleDraft(event.currentTarget.value);
            }}
            required
            pattern=".*\S.*"
            placeholder="Untitled board"
          />
        </label>
        <label>
          Project <span class="muted">(optional)</span>
          <input
            value={projectDraft()}
            onInput={(event) => {
              projectEdited = true;
              setProjectDraft(event.currentTarget.value);
            }}
            placeholder="Project name"
          />
        </label>
        <Show when={error()}>
          <div role="alert">{error()}</div>
        </Show>
        <div class="actions">
          <button type="button" onClick={() => dialog?.close()}>
            Cancel
          </button>
          <button type="submit" class="primary" disabled={busy()}>
            {props.title === undefined ? 'Create board' : 'Save changes'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
