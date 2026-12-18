export const AGENT_REQUEST_MODES = ['summary', 'classify', 'extend'] as const;
export type AgentRequestMode = (typeof AGENT_REQUEST_MODES)[number];

/** Heading in skills/agent-whiteboard/SKILL.md that tells agents how to run a copied request. */
export const AGENT_REQUEST_GUIDE = 'Requests copied from the browser';

export interface AgentRequestTarget {
  readonly boardId: string;
  readonly ids: readonly [string, ...string[]];
}

export interface AgentRequestDraft {
  readonly mode: AgentRequestMode;
  readonly text: string;
}

export interface CopyResult {
  readonly copied: boolean;
  readonly text: string;
}

const MODES: Record<AgentRequestMode, { label: string; task: (apply: string) => string }> = {
  summary: {
    label: 'Summarize',
    task: (apply) =>
      `Summarize these elements in their board order, following sections, positions, and connectors. Add the summary as one new \`text\` element with \`${apply}\`, and leave every existing element as it is.`,
  },
  classify: {
    label: 'Suggest labels',
    task: (apply) =>
      `Propose labels that group these elements, and wait for my answer before you change the board. Then define only the labels I agree to with \`defineLabel\` and add them with \`update\` and \`addLabelIds\` through \`${apply}\`. Only sticky and shape elements take labels. Leave text, properties, and positions as they are.`,
  },
  extend: {
    label: 'Extend diagram',
    task: (apply) =>
      `Continue the diagram from these elements. Add new elements and connectors with new IDs through \`${apply}\`, and connect them to the elements above where it fits. Omit \`x\` and \`y\` so new elements land in free space. Leave existing elements as they are, and do not run a top-level \`layout\`.`,
  },
};

export function agentRequestModeLabel(mode: AgentRequestMode): string {
  return MODES[mode].label;
}

export function describeCount(count: number): string {
  return `${count} ${count === 1 ? 'element' : 'elements'}`;
}

/** Freezes the board and selection a request is about. Returns undefined when nothing is selected. */
export function createAgentRequestTarget(
  boardId: string,
  ids: readonly string[],
): AgentRequestTarget | undefined {
  const [first, ...rest] = [...new Set(ids)];
  return first === undefined ? undefined : { boardId, ids: [first, ...rest] };
}

export function buildAgentRequest(target: AgentRequestTarget, mode: AgentRequestMode): string {
  const { boardId, ids } = target;
  return [
    `agent-whiteboard request: ${MODES[mode].label}`,
    `Board ID: ${boardId}`,
    `Element IDs (${ids.length}): ${JSON.stringify(ids)}`,
    '',
    `1. Run \`wb get ${boardId}\` to read the board again. Use this board ID even if another board is open or focused, and do not use \`wb get --focused\`.`,
    '2. Check that every element ID above is in `board.elements`. If any is missing, stop, list the missing IDs, and change nothing.',
    `3. ${MODES[mode].task(`wb apply ${boardId}`)}`,
    '4. Reply with the IDs you created or changed.',
    '',
    `Guide: the "${AGENT_REQUEST_GUIDE}" section of the agent-whiteboard skill.`,
  ].join('\n');
}

export function templateDraft(
  target: AgentRequestTarget,
  mode: AgentRequestMode,
): AgentRequestDraft {
  return { mode, text: buildAgentRequest(target, mode) };
}

export function isDraftEdited(target: AgentRequestTarget, draft: AgentRequestDraft): boolean {
  return draft.text !== buildAgentRequest(target, draft.mode);
}

/** Switching the task rewrites the text only while it still matches its template, so edits survive. */
export function chooseMode(
  target: AgentRequestTarget,
  draft: AgentRequestDraft,
  mode: AgentRequestMode,
): AgentRequestDraft {
  return isDraftEdited(target, draft) ? { ...draft, mode } : templateDraft(target, mode);
}

/** Feedback for the last copy attempt, shown only while the text is unchanged since that attempt. */
export function copyFeedback(result: CopyResult | undefined, text: string): string {
  if (!result || result.text !== text) return '';
  return result.copied
    ? 'Copied. Paste it into your agent chat.'
    : 'The browser blocked clipboard access. The text is selected, so press ⌘C or Ctrl+C to copy it.';
}
