import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import { BoardStateResponseSchema, type BoardDocument, type BoardSummary } from '../../shared';
import { api } from '../ui/api';
import { palette } from './palette';
import { drawingBounds, dashPattern, bounds, connection } from './previewGeometry';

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
    const boxes = drawingBounds(board()?.elements ?? {});
    if (!boxes.length) return '0 0 1 1';
    const { x, y, width, height } = bounds(boxes);
    return `${x} ${y} ${Math.max(1, width)} ${Math.max(1, height)}`;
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
          const { fill, ink } = palette[item.color];
          if (item.type === 'connector')
            return (
              <path
                d={connection(board()!.elements, item)?.path}
                stroke={ink}
                stroke-width={item.strokeWidth ?? 2}
                stroke-dasharray={dashPattern(item)}
                stroke-linecap="round"
                fill="none"
              />
            );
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
                {(item.type === 'section' ? item.title : item.text).slice(0, 16)}
              </text>
            </g>
          );
        }}
      </For>
    </svg>
  );
}
