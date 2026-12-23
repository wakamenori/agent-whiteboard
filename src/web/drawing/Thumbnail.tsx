import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  assetUrl,
  BoardStateResponseSchema,
  elementPlainText,
  type BoardDocument,
  type BoardSummary,
} from '../../shared';
import { api } from '../ui/api';
import { palette, resolveBoxVisuals, resolveConnectorStroke } from './palette';
import { connection, elementsWorldBounds } from './previewGeometry';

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
            const strokeSpec = resolveConnectorStroke(item, false);
            return (
              <path
                d={connection(board()!.elements, item)?.path}
                stroke={ink}
                stroke-width={strokeSpec.width}
                stroke-linecap="round"
                stroke-dasharray={strokeSpec.dashArray}
                fill="none"
              />
            );
          }
          if (item.type === 'image') {
            return (
              <g>
                <image
                  href={assetUrl(item.assetId)}
                  x={item.x}
                  y={item.y}
                  width={item.width}
                  height={item.height}
                  preserveAspectRatio="none"
                />
                <rect
                  x={item.x}
                  y={item.y}
                  width={item.width}
                  height={item.height}
                  rx={4}
                  ry={4}
                  fill="none"
                  stroke="#d4d7e3"
                />
              </g>
            );
          }
          const visuals = resolveBoxVisuals(item);
          const { x, y, width, height } = item;
          const shape = item.type === 'shape' && item.shape;
          const fillOpacity =
            item.type === 'section'
              ? 0.5
              : visuals.fillStyle === 'soft'
                ? 0.32
                : visuals.fillStyle === 'none'
                  ? 0
                  : 1;
          const stroke = visuals.borderStyle === 'none' ? 'none' : visuals.border;
          const dashArray = visuals.borderStyle === 'dashed' ? '6 4' : undefined;
          return (
            <g>
              <Show when={item.type !== 'text'}>
                {shape === 'diamond' ? (
                  <polygon
                    points={`${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}`}
                    fill={visuals.fill}
                    fill-opacity={fillOpacity}
                    stroke={stroke}
                    stroke-dasharray={dashArray}
                  />
                ) : (
                  <rect
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    rx={shape === 'ellipse' ? width / 2 : 5}
                    ry={shape === 'ellipse' ? height / 2 : 5}
                    fill={visuals.fill}
                    fill-opacity={fillOpacity}
                    stroke={stroke}
                    stroke-dasharray={dashArray}
                  />
                )}
              </Show>
              <text
                x={x + width / 2}
                y={y + (item.type === 'section' ? 24 : height / 2)}
                text-anchor="middle"
                dominant-baseline="middle"
                font-size={String(Math.min(16, width / 10))}
                fill={item.type === 'text' ? visuals.ink : visuals.text}
              >
                {Array.from(elementPlainText(item)).slice(0, 16).join('')}
              </text>
            </g>
          );
        }}
      </For>
    </svg>
  );
}
