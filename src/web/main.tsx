import { createSignal, onSettled, Show } from 'solid-js';
import { render } from '@solidjs/web';
import { Board } from './board/Board';
import { Home } from './home/Home';
import './styles.css';

function App() {
  const readId = () => location.pathname.match(/^\/b\/([\w-]+)\/?$/)?.[1];
  const [id, setId] = createSignal(readId());
  const route = () => setId(readId());
  onSettled(() => {
    window.addEventListener('popstate', route);
    return () => window.removeEventListener('popstate', route);
  });
  return (
    <Show when={id()} keyed fallback={<Home />}>
      {(boardId) => <Board id={boardId} />}
    </Show>
  );
}

render(() => <App />, document.getElementById('root')!);
