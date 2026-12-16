import fc from 'fast-check';
import {
  applyOperations,
  BoardOperationSchema,
  COLOR_TOKENS,
  FontSizeSchema,
  getAncestorSectionIds,
  getBoardLabels,
  getBoardProperties,
  isCard,
  ShapeKindSchema,
  type BoardDocument,
  type BoardOperation,
} from '../../src/shared';

export const GENERATED_ELEMENT_IDS = [
  'e1',
  'e2',
  'e3',
  'e4',
  'e5',
  'e6',
  'sec1',
  'sec2',
  'sec3',
  'c1',
  'c2',
] as const;

const PROP_IDS = ['p_num', 'p_txt', 'p_extra'] as const;
const LABEL_IDS = ['l_bug', 'l_feat', 'l_chore'] as const;

export interface StepSeed {
  kind: number;
  a: number;
  b: number;
  c: number;
}

export const stepSeedArb: fc.Arbitrary<StepSeed> = fc.record({
  kind: fc.integer({ min: 0, max: 29 }),
  a: fc.integer({ min: 0, max: 50 }),
  b: fc.integer({ min: 0, max: 50 }),
  c: fc.integer({ min: 0, max: 50 }),
});

function pickFrom<T>(items: readonly T[], seed: number): T {
  return items[Math.abs(seed) % items.length]!;
}

/**
 * Deterministically translates an abstract step seed into a valid `BoardOperation`
 * against `board`, covering all 8 `BoardOperation` variants.
 */
export function buildValidOperation(board: BoardDocument, step: StepSeed): BoardOperation | null {
  const elements = Object.values(board.elements);
  const nonConnectors = elements.filter((el) => el.type !== 'connector');
  const sections = elements.filter((el) => el.type === 'section');
  const props = getBoardProperties(board);
  const labels = getBoardLabels(board);
  const color = pickFrom(COLOR_TOKENS, step.b);

  switch (Math.abs(step.kind) % 10) {
    case 0: {
      const id = pickFrom(PROP_IDS, step.a);
      const existing = props.find((p) => p.id === id);
      return {
        op: 'defineProperty',
        property: {
          id,
          name: `Prop_${Math.abs(step.b) % 20}`,
          type: existing ? existing.type : step.c % 2 === 0 ? 'number' : 'text',
        },
      };
    }
    case 1: {
      if (props.length === 0) return null;
      return { op: 'deleteProperty', id: pickFrom(props, step.a).id };
    }
    case 2: {
      const id = pickFrom(LABEL_IDS, step.a);
      return {
        op: 'defineLabel',
        label: { id, name: `Lbl_${Math.abs(step.b) % 20}`, color },
      };
    }
    case 3: {
      if (labels.length === 0) return null;
      return { op: 'deleteLabel', id: pickFrom(labels, step.a).id };
    }
    case 4: {
      const id = pickFrom(['sec1', 'sec2', 'sec3'], step.a);
      const existing = board.elements[id];
      if (existing && existing.type !== 'section') return null;
      const validParents = sections.filter(
        (s) => s.id !== id && !getAncestorSectionIds(board.elements, s.id).includes(id),
      );
      const sectionId =
        step.c % 2 === 0 || validParents.length === 0 ? null : pickFrom(validParents, step.c).id;
      return {
        op: 'upsert',
        element: {
          id,
          type: 'section',
          title: `Sec ${Math.abs(step.b) % 50}`,
          color,
          sectionId,
          x: (step.a % 5) * 80,
          y: (step.b % 5) * 80,
          width: 320,
          height: 240,
        },
      };
    }
    case 5:
    case 6: {
      const id = pickFrom(['e1', 'e2', 'e3', 'e4', 'e5', 'e6'], step.a);
      const existing = board.elements[id];
      const chosenType = existing
        ? existing.type
        : pickFrom(['sticky', 'shape', 'text'] as const, step.b);
      if (chosenType === 'section' || chosenType === 'connector') return null;
      const sectionId =
        step.c % 2 === 0 || sections.length === 0 ? null : pickFrom(sections, step.c).id;
      const base = {
        id,
        color,
        sectionId,
        x: (step.a % 7) * 60,
        y: (step.b % 7) * 60,
      };
      if (chosenType === 'text') {
        return {
          op: 'upsert',
          element: {
            ...base,
            type: 'text',
            text: `Text ${step.c % 30}`,
            fontSize: pickFrom(FontSizeSchema.options, step.c),
          },
        };
      }
      const propPatch: Record<string, string | number> = {};
      if (props.length > 0 && step.c % 2 === 0) {
        const prop = pickFrom(props, step.c);
        propPatch[prop.id] = prop.type === 'number' ? (step.a % 25) - 5 : `val_${step.b % 10}`;
      }
      const chosenLabels =
        labels.length > 0 && step.b % 2 === 0 ? [pickFrom(labels, step.a).id] : undefined;
      if (chosenType === 'sticky') {
        return {
          op: 'upsert',
          element: {
            ...base,
            type: 'sticky',
            text: `Note ${step.c % 40}`,
            ...(Object.keys(propPatch).length > 0 ? { properties: propPatch } : {}),
            ...(chosenLabels ? { labelIds: chosenLabels } : {}),
          },
        };
      }
      return {
        op: 'upsert',
        element: {
          ...base,
          type: 'shape',
          shape: pickFrom(ShapeKindSchema.options, step.c),
          text: `Node ${step.c % 40}`,
          ...(Object.keys(propPatch).length > 0 ? { properties: propPatch } : {}),
          ...(chosenLabels ? { labelIds: chosenLabels } : {}),
        },
      };
    }
    case 7: {
      if (nonConnectors.length < 2) return null;
      const id = pickFrom(['c1', 'c2'], step.a);
      const existing = board.elements[id];
      if (existing && existing.type !== 'connector') return null;
      const fromEl = pickFrom(nonConnectors, step.b);
      const toEl = pickFrom(nonConnectors, step.c + 1);
      return {
        op: 'upsert',
        element: {
          id,
          type: 'connector',
          fromId: fromEl.id,
          toId: toEl.id,
          ...(step.a % 2 === 0 ? { label: `edge_${Math.abs(step.b) % 10}` } : {}),
          color,
        },
      };
    }
    case 8: {
      if (elements.length === 0) return null;
      const target = pickFrom(elements, step.a);
      if (target.type === 'connector') {
        if (nonConnectors.length === 0) return null;
        return {
          op: 'update',
          id: target.id,
          patch: {
            label: step.b % 2 === 0 ? '' : `relabeled_${Math.abs(step.c) % 10}`,
            toId: pickFrom(nonConnectors, step.c).id,
            color,
          },
        };
      }
      if (target.type === 'section') {
        const validParents = sections.filter(
          (s) =>
            s.id !== target.id && !getAncestorSectionIds(board.elements, s.id).includes(target.id),
        );
        return {
          op: 'update',
          id: target.id,
          patch: {
            title: `Renamed ${Math.abs(step.b) % 30}`,
            sectionId:
              step.c % 2 === 0 || validParents.length === 0
                ? null
                : pickFrom(validParents, step.c).id,
            color,
          },
        };
      }
      const sectionId =
        step.c % 2 === 0 || sections.length === 0 ? null : pickFrom(sections, step.c).id;
      if (isCard(target)) {
        const propPatch: Record<string, string | number | null> = {};
        if (props.length > 0) {
          const prop = pickFrom(props, step.b);
          propPatch[prop.id] =
            step.c % 3 === 0
              ? null
              : prop.type === 'number'
                ? step.a % 50
                : `updated_${step.b % 9}`;
        }
        const labelPatch =
          labels.length > 0
            ? step.a % 2 === 0
              ? { addLabelIds: [pickFrom(labels, step.c).id] }
              : { removeLabelIds: [pickFrom(labels, step.c).id] }
            : {};
        return {
          op: 'update',
          id: target.id,
          patch: {
            text: `Edited ${Math.abs(step.b) % 100}`,
            x: (step.a % 10) * 50,
            y: (step.b % 10) * 50,
            color,
            sectionId,
            ...(Object.keys(propPatch).length > 0 ? { properties: propPatch } : {}),
            ...labelPatch,
          },
        };
      }
      return {
        op: 'update',
        id: target.id,
        patch: {
          text: `TextEdited ${Math.abs(step.b) % 40}`,
          sectionId,
          color,
        },
      };
    }
    case 9: {
      if (step.b % 3 === 0 && nonConnectors.length > 0) {
        return {
          op: 'layout',
          mode: step.c % 2 === 0 ? 'flow' : 'grid',
          ...(step.c % 2 === 0 ? { direction: step.a % 2 === 0 ? 'LR' : 'TB' } : {}),
        };
      }
      if (elements.length === 0) return null;
      return { op: 'delete', id: pickFrom(elements, step.a).id };
    }
    default:
      return null;
  }
}

export function runSeededSteps(
  start: BoardDocument,
  seeds: StepSeed[],
): { board: BoardDocument; appliedOps: BoardOperation[] } {
  let board = start;
  const appliedOps: BoardOperation[] = [];
  for (const seed of seeds) {
    const op = buildValidOperation(board, seed);
    if (!op) continue;
    BoardOperationSchema.parse(op);
    board = applyOperations(board, [op]).board;
    appliedOps.push(op);
  }
  return { board, appliedOps };
}
