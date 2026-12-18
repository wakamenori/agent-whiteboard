import { createMemo, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  SafeHrefSchema,
  type RichText,
  type RichTextBlock,
  type RichTextRun,
  type RichTextStyledRun,
} from '../../shared';

export type RichTextBlockGroup =
  | { kind: 'paragraph'; block: RichTextBlock }
  | { kind: 'bullet' | 'ordered'; blocks: RichTextBlock[] };

function isBreakRun(run: RichTextRun): run is { br: true } {
  return typeof run === 'object' && 'br' in run;
}

function isEmptyParagraph(runs: readonly RichTextRun[]): boolean {
  return runs.every((run) =>
    typeof run === 'string' ? run.length === 0 : !isBreakRun(run) && run.text.length === 0,
  );
}

/**
 * Groups canonical `RichText` into consecutive paragraph, bullet-list, and ordered-list segments
 * matching the ProseMirror document structure (`p`, `ul > li > p`, `ol > li > p`).
 */
export function groupRichTextBlocks(value: RichText): RichTextBlockGroup[] {
  if (typeof value === 'string') {
    return value
      .split(/\r\n|\r|\n/)
      .map((line) => ({ kind: 'paragraph', block: { runs: line ? [line] : [] } }));
  }
  if (value.length === 0) {
    return [{ kind: 'paragraph', block: { runs: [] } }];
  }
  const groups: RichTextBlockGroup[] = [];
  for (const block of value) {
    if (block.list) {
      const prev = groups.at(-1);
      if (prev && prev.kind === block.list) {
        prev.blocks.push(block);
      } else {
        groups.push({ kind: block.list, blocks: [block] });
      }
    } else {
      groups.push({ kind: 'paragraph', block });
    }
  }
  return groups;
}

function renderStyledRun(run: RichTextStyledRun): JSX.Element {
  if (run.code) return <code>{run.text}</code>;
  let node: JSX.Element = run.text;
  if (run.href !== undefined && SafeHrefSchema.safeParse(run.href).success) {
    node = (
      <a href={run.href} target="_blank" rel="noopener noreferrer">
        {node}
      </a>
    );
  }
  if (run.strike) node = <s>{node}</s>;
  if (run.italic) node = <em>{node}</em>;
  if (run.bold) node = <strong>{node}</strong>;
  return node;
}

function BlockParagraph(props: { runs: RichTextRun[] }) {
  const hasTrailingBreak = () => {
    const last = props.runs.at(-1);
    return last !== undefined && isBreakRun(last);
  };
  return (
    <p>
      <Show when={!isEmptyParagraph(props.runs)} fallback={<br />}>
        <For each={props.runs}>
          {(run) =>
            typeof run === 'string' ? run : isBreakRun(run) ? <br /> : renderStyledRun(run)
          }
        </For>
        <Show when={hasTrailingBreak()}>
          <br />
        </Show>
      </Show>
    </p>
  );
}

/** Pure SolidJS JSX renderer for canonical `RichText` (`string | RichTextBlock[]`). */
export function RichTextView(props: { value: RichText }) {
  const groups = createMemo(() => groupRichTextBlocks(props.value));
  return (
    <For each={groups()}>
      {(group) => {
        if (group.kind === 'paragraph') {
          return <BlockParagraph runs={group.block.runs} />;
        }
        if (group.kind === 'bullet') {
          return (
            <ul>
              <For each={group.blocks}>
                {(block) => (
                  <li>
                    <BlockParagraph runs={block.runs} />
                  </li>
                )}
              </For>
            </ul>
          );
        }
        return (
          <ol>
            <For each={group.blocks}>
              {(block) => (
                <li>
                  <BlockParagraph runs={block.runs} />
                </li>
              )}
            </For>
          </ol>
        );
      }}
    </For>
  );
}
