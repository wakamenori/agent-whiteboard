import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { assetUrl, type ImageElement } from '../../../shared';
import { Icon } from '../../ui/icons';

export function ImageBox(props: { element: ImageElement; selected: boolean }) {
  const [broken, setBroken] = createSignal(false);
  createEffect(
    () => props.element.assetId,
    () => {
      setBroken(false);
    },
  );
  const style = createMemo((): JSX.CSSProperties => ({
    left: `${props.element.x}px`,
    top: `${props.element.y}px`,
    width: `${props.element.width}px`,
    height: `${props.element.height}px`,
    'z-index': props.element.zIndex,
  }));
  return (
    <div
      data-id={props.element.id}
      style={style()}
      class={['box', 'image', { selected: props.selected, broken: broken() }]}
    >
      <Show
        when={!broken()}
        fallback={
          <div class="image-fallback">
            <Icon name="image" size={28} />
            <span>{props.element.alt || 'Image unavailable'}</span>
          </div>
        }
      >
        <img
          src={assetUrl(props.element.assetId)}
          alt={props.element.alt ?? ''}
          draggable={false}
          decoding="async"
          onLoad={() => setBroken(false)}
          onError={() => setBroken(true)}
        />
      </Show>
    </div>
  );
}
