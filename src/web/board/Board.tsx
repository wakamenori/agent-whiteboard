import { createEffect, createSignal, onSettled, Show } from 'solid-js';
import { getElement, isCard, type BoardDocument, type ColorToken, type Rect } from '../../shared';
import { navigate } from '../ui/api';
import { BoardForm } from '../ui/BoardForm';
import { matchHistoryShortcut } from '../ui/editKey';
import { Icon } from '../ui/icons';
import { createLazyView } from '../ui/LazyMount';
import { Canvas } from './canvas/Canvas';
import { CardInspector } from './canvas/CardInspector';
import { createViewport, parseCaptureRect, type Viewport } from './canvas/viewport';
import { createSession, type Session } from './session';
import { createTableState } from './table/tableState';

const TableView = createLazyView(() => import('./table/TableView').then((m) => m.TableView));

function waitForImage(img: HTMLImageElement): Promise<void> {
  const loaded = img.complete
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const done = () => {
          img.removeEventListener('load', done);
          img.removeEventListener('error', done);
          resolve();
        };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      });
  return loaded.then(() => img.decode().catch(() => {}));
}

function waitForDocumentImages(timeoutMs = 5000): Promise<void> {
  const images = Array.from(document.querySelectorAll('img'));
  if (!images.length) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, timeoutMs);
    void Promise.all(images.map(waitForImage)).finally(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

function scheduleCaptureReady(isActive: () => boolean): void {
  const ready = document.fonts ? document.fonts.ready : Promise.resolve();
  void ready
    .then(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }),
    )
    .then(() => waitForDocumentImages())
    .then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (isActive()) document.documentElement.dataset.wbCapture = 'ready';
        });
      });
    });
}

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

function followBoard(
  session: Session,
  viewport: Viewport,
  captureRect: Rect | undefined,
  alive: () => boolean,
) {
  let initial = true;
  createEffect(
    () => session.board(),
    (doc) => {
      if (!doc) return;
      document.title =
        (doc.project ? '[' + doc.project + '] ' : '') + doc.title + ' - agent-whiteboard';
      if (captureRect) {
        viewport.fitRect(captureRect);
        if (initial) {
          initial = false;
          scheduleCaptureReady(alive);
        }
        return;
      }
      if (initial) {
        viewport.fit(doc.elements);
        initial = false;
      }
    },
  );
  createEffect(
    () => session.error(),
    (err) => {
      if (!captureRect || !err) return;
      document.documentElement.dataset.wbCapture = 'error';
      document.documentElement.dataset.wbCaptureError = err;
    },
  );
}

function BoardNotices(props: {
  session: Session;
  recovery: () => string[];
  clearRecovery: () => void;
}) {
  return (
    <>
      <Show when={props.recovery().length}>
        <div class="panel recovered" role="alert">
          <strong>Couldn’t save this edit. Copy your text before closing.</strong>
          <textarea
            readonly
            aria-label="Unsaved text"
            value={props.recovery().join('\n\n')}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button onClick={() => props.clearRecovery()}>Dismiss</button>
        </div>
      </Show>
      <Show when={props.session.error()}>
        <div role="alert" class="panel toast">
          {props.session.error()}
          <button aria-label="Dismiss" onClick={() => props.session.setError('')}>
            <Icon name="close" />
          </button>
        </div>
      </Show>
    </>
  );
}

export function Board(props: { id: string }) {
  const captureRect = parseCaptureRect(location.search);
  const [stickyColor, setStickyColor] = createSignal<ColorToken>('yellow');
  const viewport = createViewport();
  const tableState = createTableState();
  const [recovery, setRecovery] = createSignal<string[]>([]);
  const recover = (value: string) => setRecovery((rows) => [...rows, value]);
  const session = createSession(props.id, { live: !captureRect, recover });
  const { locked, toggleLock } = createLocks(session);
  const [table, setTable] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let timer: number;
  let alive = true;
  followBoard(session, viewport, captureRect, () => alive);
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
      if (captureRect || !session.board()) return;
      const matched = matchHistoryShortcut(event);
      if (!matched) return;
      event.preventDefault();
      session.travel(matched.redo);
    }
    function onResize() {
      if (captureRect) viewport.fitRect(captureRect);
    }
    window.addEventListener('keydown', onKeyDown);
    if (captureRect) window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      if (captureRect) {
        window.removeEventListener('resize', onResize);
        delete document.documentElement.dataset.wbCapture;
        delete document.documentElement.dataset.wbCaptureError;
      }
    };
  });

  return (
    <main class="board">
      <Show
        when={session.board()}
        fallback={
          <Show when={!captureRect}>
            <div class="empty">
              <button onClick={() => navigate('/')}>
                <Icon name="back" />
                Boards
              </button>
              {!session.error() && 'Loading board…'}
            </div>
          </Show>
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
                capture={Boolean(captureRect)}
              />
              <Show when={!captureRect}>
                <CardInspector board={doc} session={session} />
              </Show>
            </Show>
            <Show when={!captureRect}>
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
            </Show>
          </>
        )}
      </Show>
      <Show when={!captureRect}>
        <BoardNotices session={session} recovery={recovery} clearRecovery={() => setRecovery([])} />
      </Show>
    </main>
  );
}
