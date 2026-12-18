import { For, Show } from 'solid-js';
import { LineStyleSchema, type ConnectorElement, type ElementPatch } from '../../../shared';
import { Icon } from '../../ui/icons';

export function LineTools(props: {
  line: ConnectorElement;
  update: (patch: ElementPatch) => void;
  editLabel: () => void;
}) {
  return (
    <>
      <button
        title="Line style and weight"
        aria-label="Line style and weight"
        popovertarget="line-style"
      >
        <svg width="30" height="16" aria-hidden="true">
          <path
            d="M3 8 H27"
            stroke="currentColor"
            stroke-width={props.line.strokeWidth ?? 2}
            stroke-linecap="round"
            stroke-dasharray={
              props.line.lineStyle === 'dotted'
                ? '0 6'
                : props.line.lineStyle === 'dashed'
                  ? '6 5'
                  : undefined
            }
          />
        </svg>
        <Icon name="down" size={12} />
      </button>
      <div id="line-style" popover="auto" class="panel floating-menu line-options">
        <div role="group" aria-label="Line style">
          <For each={LineStyleSchema.options}>
            {(style) => (
              <button
                aria-pressed={(props.line.lineStyle ?? 'solid') === style ? 'true' : 'false'}
                onClick={() => props.update({ lineStyle: style })}
              >
                {style}
              </button>
            )}
          </For>
        </div>
        <div role="group" aria-label="Line weight">
          <For each={[1, 2, 4, 6]}>
            {(width) => (
              <button
                aria-pressed={(props.line.strokeWidth ?? 2) === width ? 'true' : 'false'}
                onClick={() => props.update({ strokeWidth: width })}
              >
                {width} px
              </button>
            )}
          </For>
        </div>
      </div>
      <For each={['startHead', 'endHead'] as const}>
        {(key) => {
          const title = key === 'startHead' ? 'Start arrow' : 'End arrow';
          const arrow = () => props.line[key] === 'arrow';
          return (
            <button
              title={title}
              aria-label={title}
              aria-pressed={arrow() ? 'true' : 'false'}
              onClick={() => props.update({ [key]: arrow() ? 'none' : 'arrow' })}
            >
              <svg
                width="18"
                height="16"
                aria-hidden="true"
                style={{ rotate: key === 'startHead' ? '180deg' : '0deg' }}
              >
                <path
                  d="M1 8 H16 M10 2 L16 8 L10 14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                />
              </svg>
            </button>
          );
        }}
      </For>
      <button title="Edit label" aria-label="Edit label" onClick={props.editLabel}>
        <Icon name="text" />
      </button>
      <Show when={props.line.waypoint}>
        <button title="Reset bend" onClick={() => props.update({ waypoint: null })}>
          Auto
        </button>
      </Show>
    </>
  );
}
