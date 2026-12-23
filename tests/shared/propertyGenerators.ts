import fc from 'fast-check';
import {
  AnchorSideSchema,
  applyOperations,
  BoardOperationSchema,
  BorderStyleSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  FillStyleSchema,
  FontSizeSchema,
  getAncestorSectionIds,
  getBoardLabels,
  getBoardProperties,
  isCard,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthSchema,
  TextAlignSchema,
  type BoardDocument,
  type BoardOperation,
  type ConnectorEndpoint,
  type RichText,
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
const SAMPLE_ASSET_IDS = [
  '0123456789abcdef0123456789abcdef.png',
  'abcdef0123456789abcdef0123456789.jpg',
  'fedcba9876543210fedcba9876543210.webp',
  '11112222333344445555666677778888.gif',
] as const;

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

function sampleRichText(prefix: string, seed: number): RichText {
  if (seed % 3 === 0) return `${prefix} ${seed % 40}`;
  if (seed % 3 === 1) {
    return [
      { runs: [{ text: `${prefix} ${seed % 20}`, bold: true }, ' detail'] },
      { list: 'bullet', runs: [{ text: `code_${seed % 10}`, code: true }] },
    ];
  }
  return [{ runs: [`${prefix}`, { br: true }, { text: `italic_${seed % 10}`, italic: true }] }];
}

function sampleEndpoint(
  nonConnectors: ReadonlyArray<{ id: string }>,
  seed: number,
  allowPoint: boolean,
): ConnectorEndpoint {
  if (allowPoint && seed % 3 === 0) {
    return { kind: 'point', x: (seed % 10) * 40, y: ((seed * 7) % 10) * 40 };
  }
  const target = pickFrom(nonConnectors, seed);
  return seed % 2 === 0
    ? { kind: 'box', id: target.id, side: pickFrom(AnchorSideSchema.options, seed) }
    : { kind: 'box', id: target.id };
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
        : pickFrom(['sticky', 'shape', 'text', 'image'] as const, step.b);
      if (chosenType === 'section' || chosenType === 'connector') return null;
      const sectionId =
        step.c % 2 === 0 || sections.length === 0 ? null : pickFrom(sections, step.c).id;
      if (chosenType === 'image') {
        return {
          op: 'upsert',
          element: {
            id,
            type: 'image',
            assetId: pickFrom(SAMPLE_ASSET_IDS, step.b),
            naturalWidth: 160 + (step.a % 8) * 80,
            naturalHeight: 120 + (step.c % 8) * 80,
            sectionId,
            x: (step.a % 7) * 60,
            y: (step.b % 7) * 60,
            ...(step.c % 2 === 0 ? { alt: `Image ${step.c % 20}` } : {}),
          },
        };
      }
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
            text: sampleRichText('Note', step.c),
            ...(step.a % 3 === 0 ? { textAlign: pickFrom(TextAlignSchema.options, step.a) } : {}),
            ...(step.b % 3 === 0 ? { fontSize: pickFrom(FontSizeSchema.options, step.b) } : {}),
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
          text: sampleRichText('Node', step.c),
          ...(step.a % 3 === 0 ? { fillStyle: pickFrom(FillStyleSchema.options, step.a) } : {}),
          ...(step.b % 3 === 0 ? { borderStyle: pickFrom(BorderStyleSchema.options, step.b) } : {}),
          ...(step.c % 4 === 0 ? { borderColor: pickFrom(COLOR_TOKENS, step.c) } : {}),
          ...(Object.keys(propPatch).length > 0 ? { properties: propPatch } : {}),
          ...(chosenLabels ? { labelIds: chosenLabels } : {}),
        },
      };
    }
    case 7: {
      if (nonConnectors.length < 2 && step.b % 3 !== 0) return null;
      const id = pickFrom(['c1', 'c2'], step.a);
      const existing = board.elements[id];
      if (existing && existing.type !== 'connector') return null;
      const start =
        nonConnectors.length === 0
          ? ({ kind: 'point', x: step.b * 10, y: step.c * 10 } as const)
          : sampleEndpoint(nonConnectors, step.b, true);
      const end =
        nonConnectors.length === 0
          ? ({ kind: 'point', x: step.b * 10 + 120, y: step.c * 10 + 40 } as const)
          : sampleEndpoint(nonConnectors, step.c + 1, true);
      return {
        op: 'upsert',
        element: {
          id,
          type: 'connector',
          start,
          end,
          routing: pickFrom(ConnectorRoutingSchema.options, step.a),
          strokeStyle: pickFrom(StrokeStyleSchema.options, step.b),
          strokeWidth: pickFrom(StrokeWidthSchema.options, step.c),
          startHead: pickFrom(ConnectorHeadSchema.options, step.b),
          endHead: pickFrom(ConnectorHeadSchema.options, step.c),
          ...(step.a % 2 === 0 ? { label: `edge_${Math.abs(step.b) % 10}` } : {}),
          color,
        },
      };
    }
    case 8: {
      if (elements.length === 0) return null;
      const target = pickFrom(elements, step.a);
      if (target.type === 'connector') {
        const end =
          nonConnectors.length === 0
            ? ({ kind: 'point', x: step.c * 15, y: step.b * 15 } as const)
            : sampleEndpoint(nonConnectors, step.c, true);
        return {
          op: 'update',
          id: target.id,
          patch: {
            label: step.b % 2 === 0 ? '' : `relabeled_${Math.abs(step.c) % 10}`,
            end,
            routing: pickFrom(ConnectorRoutingSchema.options, step.b),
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
      if (target.type === 'image') {
        return {
          op: 'update',
          id: target.id,
          patch: {
            x: (step.a % 10) * 50,
            y: (step.b % 10) * 50,
            width: 120 + (step.a % 5) * 40,
            height: 90 + (step.b % 5) * 30,
            alt: `ImageEdited ${Math.abs(step.c) % 30}`,
            sectionId,
          },
        };
      }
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
