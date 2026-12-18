import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { getElement, isCard, type ColorToken, type BoardDocument } from '../../shared';
import { navigate } from '../ui/api';
import { BoardForm } from '../ui/BoardForm';
import { matchHistoryShortcut } from '../ui/editKey';
import { Icon } from '../ui/icons';
import { Canvas } from './canvas/Canvas';
import { CardInspector } from './canvas/CardInspector';
import { createViewport, type Viewport } from './canvas/viewport';
import { createSession, type Session } from './session';
import { createTableState, TableView } from './table/TableView';

function BoardTopbar(props: {
  doc: () => BoardDocument;
  session: Session;
  viewport: Viewport;
  table: () => boolean;
  setTable: (value: boolean) => void;
  copied: () => boolean;
  onRename: () => void;
  onCopy: () => void;
}) {
  return (
    <header class="topbar">
      <div class="panel identity">
        <button aria-label="Back to boards" title="Back to boards" onClick={() => navigate('/')}>
          <Icon name="back" size={20} />
        </button>
        <span class="divider" />
        <button class="name" title="Edit project and title" onClick={props.onRename}>
          <Show when={props.doc().project}>
            <span>{props.doc().project} /</span>
          </Show>
          <strong>{props.doc().title}</strong>
          <Icon name="down" size={14} />
        </button>
        <span
          class={['status', { live: props.session.online() }]}
          role="status"
          title={props.session.online() ? 'Live' : 'Reconnecting'}
          aria-label={props.session.online() ? 'Live' : 'Reconnecting'}
        />
        <span class="divider" />
        <button
          aria-label="Undo"
          title="Undo (⌘/Ctrl Z)"
          disabled={!props.session.canUndo()}
          onClick={() => props.session.travel()}
        >
          <Icon name="undo" />
        </button>
        <button
          aria-label="Redo"
          title="Redo (⌘/Ctrl Shift Z)"
          disabled={!props.session.canRedo()}
          onClick={() => props.session.travel(true)}
        >
          <Icon name="redo" />
        </button>
      </div>
      <div class="panel view-switch" role="group" aria-label="Board view">
        <button
          aria-pressed={!props.table() ? 'true' : 'false'}
          onClick={() => props.setTable(false)}
        >
          Canvas
        </button>
        <button
          aria-pressed={props.table() ? 'true' : 'false'}
          onClick={() => props.setTable(true)}
        >
          Table
        </button>
      </div>
      <div class="panel controls">
        <Show when={!props.table()}>
          <button
            aria-label="Zoom out"
            title="Zoom out (-)"
            onClick={() => props.viewport.zoomBy(1 / 1.2)}
          >
            <Icon name="minus" />
          </button>
          <button
            class="percentage"
            title="Zoom to 100% (⇧0)"
            onClick={() => props.viewport.zoomBy(1 / props.viewport.view().zoom)}
          >
            {Math.round(props.viewport.view().zoom * 100)}%
          </button>
          <button
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => props.viewport.zoomBy(1.2)}
          >
            <Icon name="plus" />
          </button>
          <button
            aria-label="Fit View"
            title="Zoom to fit (⇧1)"
            onClick={() => props.viewport.fit(props.doc().elements)}
          >
            <Icon name="fit" />
            <span>Fit View</span>
          </button>
          <span class="divider" />
        </Show>
        <button
          class="primary"
          aria-label={props.copied() ? 'Copied' : 'Copy Board ID'}
          title="Copy Board ID"
          onClick={props.onCopy}
        >
          <Icon name={props.copied() ? 'check' : 'copy'} size={16} />
          <span>{props.copied() ? 'Copied' : 'Copy Board ID'}</span>
        </button>
      </div>
    </header>
  );
}

function createLocks(session: Session) {
  const [locked, setLocked] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(
    () => session.board(),
    (doc) => {
      if (!doc) return;
      setLocked((current) => {
        const keep = [...current].filter((id) => getElement(doc.elements, id)?.type === 'section');
        return keep.length === current.size ? current : new Set(keep);
      });
    },
  );

  function toggleLock(id: string) {
    setLocked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  return { locked, toggleLock };
}
export function Board(props: { id: string }) {
  const [stickyColor, setStickyColor] = createSignal<ColorToken>('yellow');
  const viewport = createViewport();
  const tableState = createTableState();
  const [recovery, setRecovery] = createSignal<string[]>([]);
  const recover = (value: string) => setRecovery((rows) => [...rows, value]);
  const session = createSession(props.id, recover);
  const { locked, toggleLock } = createLocks(session);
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
  function showOnCanvas(id: string) {
    const item = getElement(session.board()?.elements ?? {}, id);
    if (!item || !isCard(item)) {
      session.setError('This card no longer exists.');
      return;
    }
    session.select([id]);
    setTable(false);
    viewport.fit({ [id]: item });
  }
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
      if (!session.board()) return;
      const matched = matchHistoryShortcut(event);
      if (!matched) return;
      event.preventDefault();
      session.travel(matched.redo);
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
            <Show
              when={!table()}
              fallback={
                <TableView
                  board={doc}
                  session={session}
                  state={tableState}
                  showOnCanvas={showOnCanvas}
                />
              }
            >
              <Canvas
                recover={recover}
                stickyColor={stickyColor}
                setStickyColor={setStickyColor}
                board={doc}
                session={session}
                viewport={viewport}
                locked={locked}
                toggleLock={toggleLock}
              />
              <CardInspector board={doc} session={session} />
            </Show>
            <BoardTopbar
              doc={doc}
              session={session}
              viewport={viewport}
              table={table}
              setTable={setTable}
              copied={copied}
              onRename={() => setRenaming(true)}
              onCopy={copy}
            />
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
      <Show when={recovery().length}>
        <div class="panel recovered" role="alert">
          <strong>Couldn’t save this edit. Copy your text before closing.</strong>
          <textarea
            readonly
            aria-label="Unsaved text"
            value={recovery().join('\n\n')}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button onClick={() => setRecovery([])}>Dismiss</button>
        </div>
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
