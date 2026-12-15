import { createSignal, onCleanup, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { Home } from './Home';
import { Board } from './Board';
import './styles.css';

function App() {
  const readId = () => location.pathname.match(/^\/b\/([\w-]+)\/?$/)?.[1];
  const [id, setId] = createSignal(readId());
  const route = () => setId(readId());
  window.addEventListener('popstate', route);
  onCleanup(() => window.removeEventListener('popstate', route));
  return <Show when={id()} keyed fallback={<Home />}>{boardId => <Board id={boardId} />}</Show>;
}

render(App, document.getElementById('root')!);
