import type { JSX } from '@solidjs/web';
import {
  LINE_HEIGHT,
  SHAPE_INSCRIBE_FACTOR,
  type BoxElement,
  type RichTextList,
} from '../../shared';

export type InlineMarkName = 'bold' | 'italic' | 'strike' | 'code';
export type SelectionRange = { readonly from: number; readonly to: number };
export type RichTextActiveState = Record<
  InlineMarkName | 'link' | 'bullet' | 'ordered' | 'hasSelection',
  boolean
> & { readonly linkHref: string };

export interface RichTextFormatActions {
  focus(): void;
  toggleMark(name: InlineMarkName): void;
  toggleList(kind: RichTextList): void;
  setLink(href: string, range?: SelectionRange): boolean;
  unsetLink(range?: SelectionRange): void;
  clearFormatting(): void;
  getSelectionRange(): SelectionRange;
}

export type ScreenRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export interface CanvasMetrics {
  readonly overlay: JSX.CSSProperties;
  readonly mount: JSX.CSSProperties;
  readonly bar: JSX.CSSProperties;
  readonly borderWorldV: number;
  readonly labelsWorldH: number;
  readonly hasLabels: boolean;
}

const parsePx = (value: string) => parseFloat(value) || 0;

export function measureCanvasMetrics(
  boxEl: HTMLElement,
  element: BoxElement,
  zoom: number,
): CanvasMetrics | undefined {
  const contentEl = boxEl.querySelector<HTMLElement>('.content');
  if (!contentEl) return undefined;
  const bRect = boxEl.getBoundingClientRect();
  const cRect = contentEl.getBoundingClientRect();
  const cs = getComputedStyle(contentEl);
  const bCs = getComputedStyle(boxEl);
  const hasLabels = boxEl.classList.contains('has-labels');
  const labelsEl = hasLabels ? boxEl.querySelector<HTMLElement>('.card-labels') : null;
  const labelsWorldH = labelsEl ? labelsEl.getBoundingClientRect().height / zoom : 0;
  const borderWorldTop = parsePx(bCs.borderTopWidth);
  const borderWorldV = borderWorldTop + parsePx(bCs.borderBottomWidth);
  let top = cRect.top;
  let minWorldH = Math.max(cRect.height, bRect.bottom - cRect.top) / zoom;
  const isShape = element.type === 'shape';
  if (isShape && hasLabels) {
    minWorldH = cRect.height / zoom;
  } else if (isShape) {
    const boxInnerWorldH = Math.max(0, bRect.height / zoom - borderWorldV);
    minWorldH = boxInnerWorldH / SHAPE_INSCRIBE_FACTOR[element.shape];
    top = bRect.top + (borderWorldTop + (boxInnerWorldH - minWorldH) / 2) * zoom;
  }
  const pads = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' ');
  return {
    overlay: {
      left: `${cRect.left}px`,
      top: `${top}px`,
      width: `${cRect.width / zoom}px`,
      'min-height': `${minWorldH}px`,
      transform: `scale(${zoom})`,
      'justify-content': isShape ? 'safe center' : 'flex-start',
    },
    mount: {
      'font-size': cs.fontSize || '16px',
      'line-height': LINE_HEIGHT,
      padding: pads,
      color: cs.color,
      'text-align': cs.textAlign as JSX.CSSProperties['text-align'],
    },
    bar: {
      '--anchor-x': `${bRect.left + bRect.width / 2}px`,
      '--anchor-y': `${bRect.top - 12}px`,
    },
    borderWorldV,
    labelsWorldH,
    hasLabels,
  };
}

export function requiredWorldHeight(
  mountEl: HTMLElement,
  el: BoxElement,
  m: CanvasMetrics,
): number | undefined {
  const h = mountEl.offsetHeight;
  let needed = Math.ceil(h);
  if (el.type === 'shape') {
    const base = m.hasLabels ? m.labelsWorldH + h : h;
    needed = Math.ceil(base * SHAPE_INSCRIBE_FACTOR[el.shape] + m.borderWorldV);
  } else if (el.type === 'sticky' && m.hasLabels) {
    needed = Math.ceil(m.labelsWorldH + h);
  }
  return needed > el.height ? needed : undefined;
}

export function popoverStyle(rect: ScreenRect | undefined): JSX.CSSProperties {
  if (!rect) return { left: '50%', top: '140px', transform: 'translateX(-50%)' };
  const width = Math.min(440, window.innerWidth - 24);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
  const below = rect.top + rect.height + 6;
  const top =
    below + 260 <= window.innerHeight
      ? below
      : Math.max(72, Math.min(rect.top - 240, window.innerHeight - 280));
  return { left: `${left}px`, top: `${top}px`, width: `${width}px` };
}
