import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  CreateBoardResponseSchema,
  DeleteBoardResponseSchema,
  ListBoardsResponseSchema,
  type BoardSummary,
} from '../../shared';
import { Thumbnail } from '../drawing/Thumbnail';
import { api, errorMessage, navigate } from '../ui/api';
import { BoardForm } from '../ui/BoardForm';
import { Icon, Logo } from '../ui/icons';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Home() {
  document.title = 'Boards - agent-whiteboard';
  const [boards, setBoards] = createSignal<BoardSummary[]>([]);
  const [project, setProject] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [creating, setCreating] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal('');
  const projects = createMemo(() =>
    [
      ...new Set(
        boards()
          .map((board) => board.project ?? '')
          .filter(Boolean),
      ),
    ].sort(),
  );
  const filtered = createMemo(() =>
    boards().filter(
      (board) =>
        (!project() || board.project === project()) &&
        board.title.toLowerCase().includes(query().trim().toLowerCase()),
    ),
  );

  let request = 0;
  async function refresh() {
    const current = ++request;
    try {
      const result = await api('/api/boards', ListBoardsResponseSchema);
      if (request !== current) return;
      const sorted = [...result.boards].sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      );
      const knownProjects = new Set(sorted.map((board) => board.project ?? '').filter(Boolean));
      setBoards(sorted);
      if (project() && !knownProjects.has(project())) setProject('');
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }
  onSettled(() => {
    void refresh();
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  async function remove(board: BoardSummary) {
    if (!confirm(`Delete “${board.title}”? This cannot be undone.`)) return;
    try {
      await api('/api/boards/' + board.id, DeleteBoardResponseSchema, 'DELETE');
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function create(title: string, projectName: string) {
    const { board } = await api('/api/boards', CreateBoardResponseSchema, 'POST', {
      title,
      project: projectName || undefined,
    });
    navigate('/b/' + board.id);
  }

  return (
    <div>
      <header class="mast">
        <div class="container row">
          <div class="brand">
            <Logo />
            agent-whiteboard
          </div>
          <button class="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            New Board
          </button>
        </div>
      </header>
      <main class="container">
        <div class="row heading">
          <h1>
            Boards <span>{boards().length}</span>
          </h1>
          <label class="search">
            <Icon name="search" />
            <input
              type="search"
              aria-label="Search boards"
              placeholder="Search boards"
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
        </div>
        <nav class="projects" aria-label="Filter by project">
          <For each={['', ...projects()]}>
            {(name) => (
              <button
                aria-pressed={project() === name ? 'true' : 'false'}
                onClick={() => setProject(name)}
              >
                {name || 'All'}
              </button>
            )}
          </For>
        </nav>
        <Show when={error()}>
          <div role="alert">
            {error()} <button onClick={refresh}>Retry</button>
          </div>
        </Show>
        <Show when={!loading()} fallback={<div class="empty">Loading boards…</div>}>
          <div class="cards">
            <For each={filtered()}>
              {(board) => (
                <article class="card">
                  <a
                    href={'/b/' + board.id}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      navigate('/b/' + board.id);
                    }}
                  >
                    <div class="cover dotted">
                      <Thumbnail board={board} />
                    </div>
                    <div class="details">
                      <Show when={board.project}>
                        <span class="project">
                          <Icon name="folder" size={14} />
                          {board.project}
                        </span>
                      </Show>
                      <h2 title={board.title}>{board.title}</h2>
                      <div class="muted">
                        {board.elementCount} {board.elementCount === 1 ? 'item' : 'items'} ·{' '}
                        {date.format(new Date(board.updatedAt))}
                      </div>
                    </div>
                  </a>
                  <button
                    class="danger card-delete"
                    aria-label={'Delete ' + board.title}
                    title="Delete board"
                    onClick={() => remove(board)}
                  >
                    <Icon name="trash" />
                  </button>
                </article>
              )}
            </For>
          </div>
          <Show when={!filtered().length && !error()}>
            <div class="empty dotted">
              <Show
                when={boards().length === 0}
                fallback={
                  <>
                    <h2>No matching boards</h2>
                    <button
                      onClick={() => {
                        setQuery('');
                        setProject('');
                      }}
                    >
                      Clear filters
                    </button>
                  </>
                }
              >
                <svg aria-hidden="true" width="200" height="112" viewBox="0 0 200 112">
                  <g
                    stroke="#312d49"
                    stroke-width="2"
                    stroke-linejoin="round"
                    stroke-linecap="round"
                  >
                    <path fill="#beafff" d="M96 19 168 31 156 95 85 84Z" />
                    <path fill="#ffe084" d="M39 24 111 14 121 75 107 93 49 102Z" />
                    <path fill="#fff3c6" d="M121 75 104 78 107 93Z" />
                    <path
                      fill="none"
                      d="M60 49q16-18 15 0t17-9m-27 31 36-6M27 31l-10-5m15-5-5-10m144 49q25-13 17 4t-23 3Q147 54 140 75m-5-9 5 10 10-5"
                    />
                  </g>
                </svg>
                <h2>Create your first board</h2>
                <p>Sketch a flow, collect ideas, or work alongside your agent.</p>
                <button class="primary" onClick={() => setCreating(true)}>
                  <Icon name="plus" />
                  New Board
                </button>
              </Show>
            </div>
          </Show>
        </Show>
      </main>
      <Show when={creating()}>
        <BoardForm project={project()} onSave={create} onClose={() => setCreating(false)} />
      </Show>
    </div>
  );
}
