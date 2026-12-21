import { createSignal, onSettled, Show } from 'solid-js';
import { Portal } from '@solidjs/web';
import { createLazyView } from '../../ui/LazyMount';
import type { Labels } from '../LabelEditor';
import type { RichTextEditTarget } from '../RichTextEditor';
import type { ActiveEditingState } from '../session';
import type { QuickEditor } from './editor';
import { Box } from './Elements';

const RichTextEditor = createLazyView(() =>
  import('../RichTextEditor').then((m) => m.RichTextEditor),
);

const ignore = () => undefined;

export function QuickPreview(props: { state: QuickEditor; labels: Labels }) {
  return (
    <Show when={props.state.quickEditing()?.id} keyed>
      {(id) => <PendingCard id={id} state={props.state} labels={props.labels} />}
    </Show>
  );
}

function PendingCard(props: { id: string; state: QuickEditor; labels: Labels }) {
  let anchor: HTMLDivElement | undefined;
  const [host, setHost] = createSignal<Element>();
  onSettled(() => {
    setHost(anchor?.closest('.surface') ?? document.body);
  });
  const editing: ActiveEditingState = {
    status: 'active',
    elementId: props.id,
    surface: 'canvas',
    startText: '',
    draftText: '',
  };
  const target: RichTextEditTarget = {
    updateEditDraft: (text) => props.state.setQuickText(text),
    commitEdit: (advance) => props.state.finishQuick(advance),
    cancelEdit: () => props.state.cancelQuick(),
    acceptRemoteEdit: ignore,
  };
  return (
    <>
      <div class="pending-card" ref={(el) => (anchor = el)}>
        <Show when={props.state.quickEditing()}>
          {(card) => (
            <Box element={card()} labels={props.labels} selected={false} editing finish={ignore} />
          )}
        </Show>
      </div>
      <Show when={host()}>
        {(mount) => (
          <Portal mount={mount()}>
            <RichTextEditor
              surface="canvas"
              commitOnEnter
              editing={() => editing}
              session={target}
              element={props.state.quickEditing}
              view={props.state.quickView}
              getBoxEl={() => anchor?.querySelector<HTMLElement>('.box') ?? null}
              onAdvance={(id) => props.state.continueFrom(id)}
            />
          </Portal>
        )}
      </Show>
    </>
  );
}
