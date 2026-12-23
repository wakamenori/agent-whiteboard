import { SIDE_NORMALS, type AnchorSide, type ShapeKind } from '../../../shared';
import { matchHistoryShortcut, type HistoryKeyEvent } from '../../ui/editKey';

export function prepareCanvasHistoryShortcut(
  event: HistoryKeyEvent & { preventDefault(): void },
  hasActiveGesture: boolean,
  finishNudge: () => void,
): void {
  if (matchHistoryShortcut(event)) {
    finishNudge();
    if (hasActiveGesture) event.preventDefault();
  }
}

export const TOOLS = ['select', 'hand', 'sticky', 'shape', 'text', 'section', 'connector'] as const;
export type Tool = (typeof TOOLS)[number];

/** Keys shown in the toolbar. `resolveShortcut` also accepts the aliases. */
export const TOOL_KEYS: Record<Tool, string> = {
  select: 'V',
  hand: 'H',
  sticky: 'S',
  shape: 'R',
  text: 'T',
  section: '⇧S',
  connector: 'X',
};
export const SHAPE_KEYS: Partial<Record<ShapeKind, string>> = { rectangle: 'R', ellipse: 'O' };

export type Shortcut =
  | { type: 'tool'; tool: Tool; kind?: ShapeKind }
  | { type: 'insertImage' }
  | { type: 'zoom'; to: 'in' | 'out' | 'reset' | 'fit' | 'selection' }
  | { type: 'nudge'; x: number; y: number }
  | { type: 'undo' | 'redo' | 'duplicate' | 'selectAll' };

const PLAIN: Record<string, Shortcut> = {
  v: { type: 'tool', tool: 'select' },
  h: { type: 'tool', tool: 'hand' },
  s: { type: 'tool', tool: 'sticky' },
  r: { type: 'tool', tool: 'shape', kind: 'rectangle' },
  o: { type: 'tool', tool: 'shape', kind: 'ellipse' },
  t: { type: 'tool', tool: 'text' },
  x: { type: 'tool', tool: 'connector' },
  l: { type: 'tool', tool: 'connector' },
  i: { type: 'insertImage' },
  // A frame in Figma Design. Sections are the closest thing here.
  f: { type: 'tool', tool: 'section' },
};
const SHIFTED: Record<string, Shortcut> = {
  s: { type: 'tool', tool: 'section' },
  l: { type: 'tool', tool: 'connector' },
};
/** By physical key, because Shift turns digits into symbols that differ between layouts. */
const SHIFTED_DIGITS: Record<string, Shortcut> = {
  Digit0: { type: 'zoom', to: 'reset' },
  Digit1: { type: 'zoom', to: 'fit' },
  Digit2: { type: 'zoom', to: 'selection' },
};
const ARROWS: Record<string, AnchorSide> = {
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'top',
  arrowdown: 'bottom',
};

export interface ShortcutKeyEvent {
  key: string;
  code: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

function resolveModifiedShortcut(key: string, event: ShortcutKeyEvent): Shortcut | undefined {
  if (key === 'z') return { type: event.shiftKey ? 'redo' : 'undo' };
  // Shift+- types "=" on a Japanese keyboard.
  if (key === '+' || (key === '=' && event.code !== 'Minus')) return { type: 'zoom', to: 'in' };
  if (key === '-') return { type: 'zoom', to: 'out' };
  if (event.shiftKey) return;
  if (key === 'd') return { type: 'duplicate' };
  if (key === 'a') return { type: 'selectAll' };
  if (key === '0') return { type: 'zoom', to: 'reset' };
  return;
}

export function arrowStep(event: Pick<ShortcutKeyEvent, 'key' | 'shiftKey'>) {
  const key = event.key.toLowerCase();
  const side = Object.hasOwn(ARROWS, key) ? ARROWS[key] : undefined;
  if (!side) return;
  return { side, distance: event.shiftKey ? 10 : 1 };
}

/** FigJam's keyboard shortcuts for what this whiteboard supports. */
export function resolveShortcut(event: ShortcutKeyEvent): Shortcut | undefined {
  if (event.altKey) return;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) return resolveModifiedShortcut(key, event);
  if (event.shiftKey && Object.hasOwn(SHIFTED_DIGITS, event.code)) {
    return SHIFTED_DIGITS[event.code];
  }
  const step = arrowStep(event);
  if (step) {
    const { x, y } = SIDE_NORMALS[step.side];
    return { type: 'nudge', x: x * step.distance, y: y * step.distance };
  }
  if (key === '+' || (key === '=' && !event.shiftKey)) return { type: 'zoom', to: 'in' };
  if (key === '-' || key === '_') return { type: 'zoom', to: 'out' };
  const tools = event.shiftKey ? SHIFTED : PLAIN;
  return Object.hasOwn(tools, key) ? tools[key] : undefined;
}
