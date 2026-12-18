import { createSignal, createUniqueId, flush, For, Show } from 'solid-js';
import { Icon } from '../../ui/icons';
import {
  AGENT_REQUEST_MODES,
  agentRequestModeLabel,
  chooseMode,
  copyFeedback,
  createAgentRequestTarget,
  describeCount,
  isDraftEdited,
  templateDraft,
  type AgentRequestDraft,
  type AgentRequestMode,
  type AgentRequestTarget,
  type CopyResult,
} from './agentRequestText';

interface RequestSession {
  readonly target: AgentRequestTarget;
  readonly draft: AgentRequestDraft;
  readonly copy?: CopyResult;
}

function AgentRequestForm(props: {
  session: RequestSession;
  titleId: string;
  setTextarea: (el: HTMLTextAreaElement) => void;
  choose: (mode: AgentRequestMode) => void;
  edit: (text: string) => void;
  reset: () => void;
  copy: () => void;
  close: () => void;
}) {
  const name = createUniqueId();
  const feedback = () => copyFeedback(props.session.copy, props.session.draft.text);
  const copied = () => Boolean(props.session.copy?.copied && feedback());
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.copy();
      }}
    >
      <div class="row">
        <h2 id={props.titleId}>Ask agent</h2>
        <button type="button" aria-label="Close" onClick={props.close}>
          <Icon name="close" />
        </button>
      </div>
      <p class="agent-request-intro">
        Paste this into your agent chat. It names this board and{' '}
        {describeCount(props.session.target.ids.length)}, so it stays valid after you change the
        selection or switch boards. Nothing is sent from this page.
      </p>
      <fieldset class="agent-request-modes">
        <legend>Task</legend>
        <div>
          <For each={AGENT_REQUEST_MODES}>
            {(mode) => (
              <label>
                <input
                  type="radio"
                  name={name}
                  value={mode}
                  checked={props.session.draft.mode === mode}
                  autofocus={props.session.draft.mode === mode}
                  onChange={() => props.choose(mode)}
                />
                {agentRequestModeLabel(mode)}
              </label>
            )}
          </For>
        </div>
      </fieldset>
      <label class="agent-request-text">
        Request
        <textarea
          ref={props.setTextarea}
          value={props.session.draft.text}
          spellcheck={false}
          rows={12}
          onInput={(event) => props.edit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
            if (event.isComposing) return;
            event.preventDefault();
            props.copy();
          }}
        />
      </label>
      <p
        class={['agent-request-status', { blocked: props.session.copy?.copied === false }]}
        role="status"
      >
        {feedback()}
      </p>
      <div class="actions">
        <Show when={isDraftEdited(props.session.target, props.session.draft)}>
          <button type="button" class="agent-request-reset" onClick={props.reset}>
            Reset text
          </button>
        </Show>
        <button type="button" onClick={props.close}>
          Close
        </button>
        <button type="submit" class="primary" title="Copy request (⌘/Ctrl Enter)">
          <Icon name={copied() ? 'check' : 'copy'} size={16} />
          {copied() ? 'Copied' : 'Copy request'}
        </button>
      </div>
    </form>
  );
}

export function AgentRequest(props: { boardId: string; ids: string[] }) {
  let dialog: HTMLDialogElement | undefined;
  let textarea: HTMLTextAreaElement | undefined;
  const titleId = createUniqueId();
  const [session, setSession] = createSignal<RequestSession | undefined>(undefined);
  const count = () => createAgentRequestTarget(props.boardId, props.ids)?.ids.length ?? 0;
  const updateDraft = (next: (current: RequestSession) => AgentRequestDraft) =>
    setSession((current) => current && { target: current.target, draft: next(current) });

  function open() {
    const target = createAgentRequestTarget(props.boardId, props.ids);
    if (!target || !dialog || dialog.open) return;
    setSession({ target, draft: templateDraft(target, 'summary') });
    flush();
    dialog.showModal();
  }

  async function copy() {
    const current = session();
    if (!current) return;
    const { text } = current.draft;
    let copied = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
    }
    setSession((latest) =>
      latest?.target === current.target ? { ...latest, copy: { copied, text } } : latest,
    );
    if (copied) return;
    textarea?.focus();
    textarea?.select();
  }

  return (
    <>
      <button
        type="button"
        class="agent-request-trigger"
        title={`Ask agent about ${describeCount(count())}`}
        aria-haspopup="dialog"
        disabled={!count()}
        onClick={open}
        onKeyDown={(event) => {
          // Canvas shortcuts listen on window, where Enter edits the card and Space starts panning.
          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        }}
      >
        Ask agent
      </button>
      <dialog
        ref={(el) => {
          dialog = el;
        }}
        class="agent-request"
        aria-labelledby={titleId}
        onClose={() => setSession(undefined)}
      >
        <Show when={session()}>
          {(current) => (
            <AgentRequestForm
              session={current()}
              titleId={titleId}
              setTextarea={(el) => {
                textarea = el;
              }}
              choose={(mode) => updateDraft(({ target, draft }) => chooseMode(target, draft, mode))}
              edit={(text) => updateDraft(({ draft }) => ({ ...draft, text }))}
              reset={() => updateDraft(({ target, draft }) => templateDraft(target, draft.mode))}
              copy={() => void copy()}
              close={() => dialog?.close()}
            />
          )}
        </Show>
      </dialog>
    </>
  );
}
