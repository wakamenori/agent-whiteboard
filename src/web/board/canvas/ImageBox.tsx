import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { assetUrl, type ImageElement } from '../../../shared';
import { Icon } from '../../ui/icons';

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 15_000;

async function probeAssetReady(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

export function watchAssetRecovery(
  url: string,
  onRecovered: () => void,
  options: {
    baseMs?: number;
    maxMs?: number;
    probe?: (target: string) => Promise<boolean>;
  } = {},
): () => void {
  const baseMs = options.baseMs ?? RETRY_BASE_MS;
  const maxMs = options.maxMs ?? RETRY_MAX_MS;
  const probe = options.probe ?? probeAssetReady;
  let cancelled = false;
  let inFlight = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    if (cancelled) return;
    const delay = Math.min(baseMs * 2 ** attempt, maxMs);
    timer = setTimeout(() => {
      timer = undefined;
      void tryRecover();
    }, delay);
  };

  const tryRecover = async () => {
    if (cancelled || inFlight) return;
    inFlight = true;
    const ok = await probe(url);
    inFlight = false;
    if (cancelled) return;
    if (ok) {
      onRecovered();
      return;
    }
    attempt += 1;
    schedule();
  };

  const onWake = () => {
    if (cancelled || inFlight) return;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    void tryRecover();
  };

  schedule();
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
  }
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
    }
  };
}

export function ImageBox(props: { element: ImageElement; selected: boolean }) {
  const [broken, setBroken] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  createEffect(
    () => props.element.assetId,
    () => {
      setBroken(false);
      setRetry(0);
    },
  );
  createEffect(
    () => (broken() ? assetUrl(props.element.assetId) : undefined),
    (url) => {
      if (!url) return;
      return watchAssetRecovery(url, () => {
        setRetry((count) => count + 1);
        setBroken(false);
      });
    },
  );
  const src = () => {
    const base = assetUrl(props.element.assetId);
    return retry() ? `${base}?r=${retry()}` : base;
  };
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
          src={src()}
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
