import {
  applyOperations,
  isBox,
  SECTION_PADDING,
  SECTION_HEADER_HEIGHT,
  type BoardDocument,
  type BoardElements,
  type BoardElement,
  type BoardOperation,
} from '../../../shared';
import { membershipOperations } from './actions';
import { bounds, getBox } from './geometry';

export function revealDelta(start: number, end: number, min: number, max: number) {
  if (end - start > max - min) return start > min ? min - start : Math.max(0, max - end);
  return Math.max(min - start, Math.min(0, max - end));
}

export function wrapSelection(elements: BoardElements, items: BoardElement[], id: string) {
  const boxes = items.filter(isBox);
  const sectionId = boxes[0]?.sectionId ?? null;
  if (!boxes.length || boxes.some((box) => (box.sectionId ?? null) !== sectionId)) return;
  const rect = bounds(boxes);
  const frame = {
    id,
    sectionId,
    x: rect.x - SECTION_PADDING,
    y: rect.y - SECTION_HEADER_HEIGHT,
    width: rect.width + SECTION_PADDING * 2,
    height: rect.height + SECTION_HEADER_HEIGHT + SECTION_PADDING,
  };
  const contents = membershipOperations(elements, frame);
  const selected = new Set(boxes.map((box) => box.id));
  const members = contents.flatMap((op) => (op.op === 'update' ? [op.id] : []));
  const extras = members.filter((key) => !selected.has(key));
  const operations: BoardOperation[] = [
    { op: 'upsert', element: { ...frame, type: 'section', title: 'Section' } },
    ...contents,
  ];
  return { frame, members, extras, operations };
}

export function touchesLockedFrame(
  doc: BoardDocument,
  ops: BoardOperation[],
  locked: ReadonlySet<string>,
) {
  if (!locked.size || !ops.length) return false;
  const next = applyOperations(doc, ops, doc.updatedAt).board.elements;
  for (const id of locked) {
    const before = getBox(doc.elements, id);
    const after = getBox(next, id);
    if (before?.type !== 'section') continue;
    if (
      !after ||
      before.sectionId !== after.sectionId ||
      before.x !== after.x ||
      before.y !== after.y ||
      before.width !== after.width ||
      before.height !== after.height
    )
      return true;
  }
  return false;
}
