import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { isEditableEventTarget } from '../../ui/editKey';
import { Icon } from '../../ui/icons';
import { position } from './Elements';
import type { Rect } from './geometry';
import {
  activeIndex,
  describeInspection,
  describeResults,
  elementBounds,
  findMatches,
  focusView,
  isFindShortcut,
  isViewEmpty,
  originOf,
  stepMatch,
  summarizeExternalChanges,
  unionBounds,
  type NavigationMode,
  type SearchCursor,
  type View,
} from './navigation';
import type { CanvasProps } from './state';

const readScreen = () => ({ width: innerWidth, height: innerHeight });
const composing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229;

function createNavigation(props: CanvasProps) {
  const elements = () => props.board().elements;
  const [mode, setMode] = createSignal<NavigationMode>({ kind: 'idle' });
  const [query, setQuery] = createSignal('');
  const [cursor, setCursor] = createSignal<SearchCursor>({ index: 0 });
  const [screen, setScreen] = createSignal(readScreen());
  const matches = createMemo(() =>
    mode().kind === 'search' ? findMatches(elements(), query()) : [],
  );
  let root: HTMLElement | undefined;
  let input: HTMLInputElement | undefined;
  let returnFocus: Element | null = null;

  function show(rect: Rect | undefined) {
    if (!rect) return;
    const view = props.viewport.view();
    const next = focusView(view, rect, screen());
    if (next !== view) props.viewport.setView(next);
  }

  function enter(next: NavigationMode) {
    if (mode().kind === 'idle') returnFocus = document.activeElement;
    setMode(next);
  }

  function close(restore: boolean) {
    const current = mode();
    if (current.kind === 'idle') return;
    if (root?.contains(document.activeElement)) {
      if (returnFocus instanceof HTMLElement && returnFocus.isConnected) {
        returnFocus.focus({ preventScroll: true });
      } else if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
    setMode({ kind: 'idle' });
    if (restore) props.viewport.setView(current.origin);
  }

  function find() {
    const current = mode();
    if (current.kind === 'search') {
      input?.focus({ preventScroll: true });
      input?.select();
      return;
    }
    enter({ kind: 'search', origin: originOf(current, props.viewport.view()) });
  }

  function step(delta: 1 | -1) {
    const next = stepMatch(matches(), cursor(), delta);
    setCursor(next);
    if (next.id) show(elementBounds(elements(), next.id));
  }

  /** The only path from search to the shared selection. */
  function choose() {
    const current = cursor();
    const target =
      activeIndex(matches(), current) >= 0 ? current : stepMatch(matches(), current, 1);
    if (!target.id) return;
    show(elementBounds(elements(), target.id));
    props.session.select([target.id]);
    close(false);
  }

  function inspect(ids: string[]) {
    const rect = unionBounds(elements(), ids);
    props.session.dismissChanges();
    if (!rect) return;
    enter({ kind: 'inspect', ids, origin: originOf(mode(), props.viewport.view()) });
    show(rect);
  }

  const highlights = createMemo(() => {
    const current = mode();
    const ids =
      current.kind === 'search' ? matches() : current.kind === 'inspect' ? current.ids : [];
    const active = current.kind === 'search' ? cursor().id : undefined;
    return ids.flatMap((id) => {
      const rect = elementBounds(elements(), id);
      return rect ? [{ id, rect, strong: current.kind === 'inspect' || id === active }] : [];
    });
  });

  function keyDown(event: KeyboardEvent, dragging: boolean) {
    if (event.defaultPrevented || composing(event) || dragging) return;
    const own = event.target instanceof Node && Boolean(root?.contains(event.target));
    if (!own && (isEditableEventTarget(event.target) || document.querySelector('dialog[open]'))) {
      return;
    }
    if (isFindShortcut(event)) {
      event.preventDefault();
      find();
    } else if (event.key === 'Escape' && mode().kind !== 'idle') {
      event.preventDefault();
      close(true);
    }
  }

  return {
    mode,
    query,
    matches,
    status: () => describeResults(query(), matches(), cursor()),
    highlights,
    changes: createMemo(() => {
      const changes = props.session.externalChanges();
      return changes && summarizeExternalChanges(elements(), changes);
    }),
    empty: createMemo(() => isViewEmpty(elements(), props.viewport.view(), screen())),
    setRoot: (el: HTMLElement) => {
      root = el;
    },
    setInput: (el: HTMLInputElement) => {
      input = el;
    },
    resize: () => setScreen(readScreen()),
    search: (value: string) => {
      setQuery(value);
      setCursor((current) => ({ id: current.id, index: 0 }));
    },
    keyDown,
    close,
    step,
    choose,
    inspect,
  };
}

type Navigation = ReturnType<typeof createNavigation>;

function SearchPanel(props: { nav: Navigation }) {
  let input: HTMLInputElement | undefined;
  const none = () => !props.nav.matches().length;
  onSettled(() => {
    input?.focus({ preventScroll: true });
    input?.select();
  });
  return (
    <div class="panel nav-search" role="search">
      <Icon name="search" size={16} />
      <input
        ref={(el) => {
          input = el;
          el.value = props.nav.query();
          props.nav.setInput(el);
        }}
        aria-label="Search board"
        placeholder="Find text, sections, labels"
        autocomplete="off"
        onInput={(event) => {
          if (!event.isComposing) props.nav.search(event.currentTarget.value);
        }}
        onCompositionEnd={(event) => props.nav.search(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || composing(event)) return;
          event.preventDefault();
          if (event.metaKey || event.ctrlKey) props.nav.choose();
          else props.nav.step(event.shiftKey ? -1 : 1);
        }}
      />
      <span class="nav-count" role="status" aria-live="polite">
        {props.nav.status()}
      </span>
      <button
        class="nav-prev"
        aria-label="Previous result"
        title="Previous result (⇧Enter)"
        disabled={none()}
        onClick={() => props.nav.step(-1)}
      >
        <Icon name="down" size={16} />
      </button>
      <button
        aria-label="Next result"
        title="Next result (Enter)"
        disabled={none()}
        onClick={() => props.nav.step(1)}
      >
        <Icon name="down" size={16} />
      </button>
      <button title="Select result (⌘/Ctrl Enter)" disabled={none()} onClick={props.nav.choose}>
        Select
      </button>
      <button
        aria-label="Close search"
        title="Close and return (Esc)"
        onClick={() => props.nav.close(true)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function Highlights(props: { view: View; nav: Navigation }) {
  return (
    <div class="nav-highlights" aria-hidden="true">
      <div
        class="nav-layer"
        style={{
          transform: `translate(${props.view.x}px, ${props.view.y}px) scale(${props.view.zoom})`,
          '--zoom': props.view.zoom,
        }}
      >
        <For each={props.nav.highlights()} keyed={(item) => item.id}>
          {(item) => (
            <div class={['nav-hit', { strong: item().strong }]} style={position(item().rect)} />
          )}
        </For>
      </div>
    </div>
  );
}

/** Search (⌘/Ctrl F), the external-change notice, and the way back when nothing is in view. */
export function Navigator(props: CanvasProps) {
  const nav = createNavigation(props);
  const inspecting = () => {
    const current = nav.mode();
    return current.kind === 'inspect' ? current : undefined;
  };

  onSettled(() => {
    const pointers = new Set<number>();
    const keyDown = (event: KeyboardEvent) => nav.keyDown(event, pointers.size > 0);
    const pointerDown = (event: PointerEvent) => {
      pointers.add(event.pointerId);
      // Working on the canvas keeps the place the search or inspection led to.
      if (event.target instanceof Element && event.target.closest('.surface')) nav.close(false);
    };
    const pointerUp = (event: PointerEvent) => pointers.delete(event.pointerId);
    const blur = () => pointers.clear();
    window.addEventListener('keydown', keyDown, { capture: true });
    window.addEventListener('pointerdown', pointerDown, { capture: true });
    window.addEventListener('pointerup', pointerUp, { capture: true });
    window.addEventListener('pointercancel', pointerUp, { capture: true });
    window.addEventListener('blur', blur);
    window.addEventListener('resize', nav.resize);
    return () => {
      window.removeEventListener('keydown', keyDown, { capture: true });
      window.removeEventListener('pointerdown', pointerDown, { capture: true });
      window.removeEventListener('pointerup', pointerUp, { capture: true });
      window.removeEventListener('pointercancel', pointerUp, { capture: true });
      window.removeEventListener('blur', blur);
      window.removeEventListener('resize', nav.resize);
    };
  });

  return (
    <>
      <Show when={nav.highlights().length}>
        <Highlights view={props.viewport.view()} nav={nav} />
      </Show>
      <Show when={nav.empty()}>
        <div class="panel nav-recenter">
          <span>Nothing in view</span>
          <button
            title="Zoom to fit (⇧1)"
            onClick={() => props.viewport.fit(props.board().elements)}
          >
            <Icon name="fit" size={16} />
            Show all
          </button>
        </div>
      </Show>
      <div class="navigator" ref={nav.setRoot}>
        <Show when={nav.mode().kind === 'search'}>
          <SearchPanel nav={nav} />
        </Show>
        <Show when={inspecting()}>
          {(inspection) => (
            <div class="panel nav-bar" role="group" aria-label="External changes">
              <span>{describeInspection(inspection().ids)}</span>
              <button title="Return to the previous view (Esc)" onClick={() => nav.close(true)}>
                <Icon name="back" size={16} />
                Back
              </button>
              <button title="Stay here" onClick={() => nav.close(false)}>
                Done
              </button>
            </div>
          )}
        </Show>
        <Show when={nav.changes()}>
          {(summary) => (
            <div class="panel nav-notice" role="status">
              <span>{summary().message}</span>
              <Show when={summary().ids.length}>
                <button onClick={() => nav.inspect(summary().ids)}>Show changes</button>
              </Show>
              <button
                aria-label="Dismiss"
                title="Dismiss"
                onClick={() => props.session.dismissChanges()}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
        </Show>
      </div>
    </>
  );
}
