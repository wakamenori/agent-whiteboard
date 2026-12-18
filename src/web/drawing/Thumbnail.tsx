import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  BoardStateResponseSchema,
  plainText,
  type BoardDocument,
  type BoardSummary,
  type BoxElement,
} from '../../shared';
import { api } from '../ui/api';
import { palette } from './palette';
import { connection, elementsWorldBounds } from './previewGeometry';

function thumbnailLabel(item: BoxElement): string {
  switch (item.type) {
    case 'section':
      return item.title;
    case 'sticky':
    case 'shape':
    case 'text':
      return plainText(item.text);
  }
}

export function Thumbnail(props: { board: BoardSummary }) {
  let svg: SVGSVGElement | undefined;
  const [board, setBoard] = createSignal<BoardDocument>();
  onSettled(() => {
    if (!props.board.elementCount || !svg) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      api('/api/boards/' + props.board.id, BoardStateResponseSchema)
        .then((result) => setBoard(result.board))
        .catch(() => {});
    });
    observer.observe(svg);
    return () => observer.disconnect();
  });
  const items = createMemo(() =>
    Object.values(board()?.elements ?? {}).sort((a, b) => a.zIndex - b.zIndex),
  );
  const view = () => {
    const current = board();
    if (!current) return '0 0 1 1';
    const rect = elementsWorldBounds(current.elements, items());
    if (!rect) return '0 0 1 1';
    return `${rect.x} ${rect.y} ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`;
  };
  return (
    <svg
      ref={(el) => {
        svg = el;
      }}
      viewBox={view()}
      width="80%"
      height="75%"
      aria-hidden="true"
    >
      <For each={items()}>
        {(item) => {
          if (item.type === 'connector') {
            const { ink } = palette[item.color];
            return (
              <path
                d={connection(board()!.elements, item)?.path}
                stroke={ink}
                stroke-width="2"
                fill="none"
              />
            );
          }
          const { fill, ink } = palette[item.color];
          const { x, y, width, height } = item;
          const shape = item.type === 'shape' && item.shape;
          return (
            <g>
              <Show when={item.type !== 'text'}>
                {shape === 'diamond' ? (
                  <polygon
                    points={`${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}`}
                    fill={fill}
                    stroke={ink}
                  />
                ) : (
                  <rect
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    rx={shape === 'ellipse' ? width / 2 : 5}
                    ry={shape === 'ellipse' ? height / 2 : 5}
                    fill={fill}
                    stroke={ink}
                    opacity={item.type === 'section' ? 0.5 : 1}
                  />
                )}
              </Show>
              <text
                x={x + width / 2}
                y={y + (item.type === 'section' ? 24 : height / 2)}
                text-anchor="middle"
                dominant-baseline="middle"
                font-size={String(Math.min(16, width / 10))}
                fill={item.type === 'text' ? ink : '#303140'}
              >
                {thumbnailLabel(item).slice(0, 16)}
              </text>
            </g>
          );
        }}
      </For>
    </svg>
  );
}
