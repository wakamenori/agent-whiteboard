import { createComponent, createSignal, onSettled, Show, type Component } from 'solid-js';

export function createLazyView<P extends object>(load: () => Promise<Component<P>>): Component<P> {
  let cached: { view: Component<P> } | undefined;
  let pending: Promise<Component<P>> | undefined;
  return (props: P) => {
    const [loaded, setLoaded] = createSignal<{ view: Component<P> } | undefined>(cached);
    if (!cached) {
      onSettled(() => {
        void (pending ??= load()).then((view) => {
          cached = { view };
          setLoaded(cached);
        });
      });
    }
    return <Show when={loaded()}>{(entry) => createComponent(entry().view, props)}</Show>;
  };
}
