import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { navigate } from '../ui/api';
import { BoardForm } from '../ui/BoardForm';
import { Icon } from '../ui/icons';
import { Canvas } from './canvas/Canvas';
import { CardInspector } from './canvas/CardInspector';
import { createViewport } from './canvas/viewport';
import { createSession } from './session';
import { TableView } from './table/TableView';

export function Board(props: { id: string }) {
  const session = createSession(props.id);
  const viewport = createViewport();
  const [table, setTable] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let timer: number;
  let initial = true;
  createEffect(
    () => session.board(),
    (doc) => {
      if (!doc) return;
      document.title =
        (doc.project ? '[' + doc.project + '] ' : '') + doc.title + ' - agent-whiteboard';
      if (initial) {
        viewport.fit(doc.elements);
        initial = false;
      }
    },
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.id);
      setCopied(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt('Copy Board ID', props.id);
    }
  }
  onSettled(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'z' ||
        !session.board()
      ) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest('textarea,input,select,dialog,[contenteditable]')
      ) {
        return;
      }
      event.preventDefault();
      session.travel(event.shiftKey);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  });

  return (
    <main class="board">
      <Show
        when={session.board()}
        fallback={
          <div class="empty">
            <button onClick={() => navigate('/')}>
              <Icon name="back" />
              Boards
            </button>
            {!session.error() && 'Loading board…'}
          </div>
        }
      >
        {(doc) => (
          <>
            <Show when={!table()} fallback={<TableView board={doc} session={session} />}>
              <Canvas board={doc} session={session} viewport={viewport} />
              <CardInspector board={doc} session={session} />
            </Show>
            <header class="topbar">
              <div class="panel identity">
                <button
                  aria-label="Back to boards"
                  title="Back to boards"
                  onClick={() => navigate('/')}
                >
                  <Icon name="back" size={20} />
                </button>
                <span class="divider" />
                <button
                  class="name"
                  title="Edit project and title"
                  onClick={() => setRenaming(true)}
                >
                  <Show when={doc().project}>
                    <span>{doc().project} /</span>
                  </Show>
                  <strong>{doc().title}</strong>
                  <Icon name="down" size={14} />
                </button>
                <span
                  class={['status', { live: session.online() }]}
                  role="status"
                  title={session.online() ? 'Live' : 'Reconnecting'}
                  aria-label={session.online() ? 'Live' : 'Reconnecting'}
                />
                <span class="divider" />
                <button
                  aria-label="Undo"
                  title="Undo (⌘/Ctrl Z)"
                  disabled={!session.canUndo()}
                  onClick={() => session.travel()}
                >
                  <Icon name="undo" />
                </button>
                <button
                  aria-label="Redo"
                  title="Redo (⌘/Ctrl Shift Z)"
                  disabled={!session.canRedo()}
                  onClick={() => session.travel(true)}
                >
                  <Icon name="redo" />
                </button>
              </div>
              <div class="panel view-switch" role="group" aria-label="Board view">
                <button aria-pressed={!table() ? 'true' : 'false'} onClick={() => setTable(false)}>
                  Canvas
                </button>
                <button aria-pressed={table() ? 'true' : 'false'} onClick={() => setTable(true)}>
                  Table
                </button>
              </div>
              <div class="panel controls">
                <Show when={!table()}>
                  <button
                    aria-label="Zoom out"
                    title="Zoom out (-)"
                    onClick={() => viewport.zoomBy(1 / 1.2)}
                  >
                    <Icon name="minus" />
                  </button>
                  <button
                    class="percentage"
                    title="Zoom to 100% (⇧0)"
                    onClick={() => viewport.zoomBy(1 / viewport.view().zoom)}
                  >
                    {Math.round(viewport.view().zoom * 100)}%
                  </button>
                  <button
                    aria-label="Zoom in"
                    title="Zoom in (+)"
                    onClick={() => viewport.zoomBy(1.2)}
                  >
                    <Icon name="plus" />
                  </button>
                  <button
                    aria-label="Fit View"
                    title="Zoom to fit (⇧1)"
                    onClick={() => viewport.fit(doc().elements)}
                  >
                    <Icon name="fit" />
                    <span>Fit View</span>
                  </button>
                  <span class="divider" />
                </Show>
                <button
                  class="primary"
                  aria-label={copied() ? 'Copied' : 'Copy Board ID'}
                  title="Copy Board ID"
                  onClick={copy}
                >
                  <Icon name={copied() ? 'check' : 'copy'} size={16} />
                  <span>{copied() ? 'Copied' : 'Copy Board ID'}</span>
                </button>
              </div>
            </header>
            <Show when={renaming()}>
              <BoardForm
                title={doc().title}
                project={doc().project}
                onClose={() => setRenaming(false)}
                onSave={async (title, project) => session.rename(title, project)}
              />
            </Show>
          </>
        )}
      </Show>
      <Show when={session.error()}>
        <div role="alert" class="panel toast">
          {session.error()}
          <button aria-label="Dismiss" onClick={() => session.setError('')}>
            <Icon name="close" />
          </button>
        </div>
      </Show>
    </main>
  );
}
