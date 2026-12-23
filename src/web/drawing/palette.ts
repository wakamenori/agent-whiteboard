import type {
  BorderStyle,
  ColoredBoxElement,
  ColorToken,
  ConnectorElement,
  FillStyle,
  TextAlign,
} from '../../shared';

export const DARK_CONTRAST_TEXT = '#1e2238';

export const palette: Record<
  ColorToken,
  { fill: string; ink: string; text: string; bold?: boolean }
> = {
  // Row 1: FigJam light / pastel tones
  white: { fill: '#ffffff', ink: '#8b92a6', text: DARK_CONTRAST_TEXT },
  gray: { fill: '#e6e8f0', ink: '#555c70', text: DARK_CONTRAST_TEXT },
  red: { fill: '#ffc7c2', ink: '#cf363c', text: DARK_CONTRAST_TEXT },
  orange: { fill: '#ffc899', ink: '#c95c16', text: DARK_CONTRAST_TEXT },
  yellow: { fill: '#ffea89', ink: '#a77009', text: DARK_CONTRAST_TEXT },
  green: { fill: '#b1edcc', ink: '#178359', text: DARK_CONTRAST_TEXT },
  teal: { fill: '#a3ece4', ink: '#0d7d74', text: DARK_CONTRAST_TEXT },
  blue: { fill: '#bfdfff', ink: '#2361be', text: DARK_CONTRAST_TEXT },
  purple: { fill: '#d6c6ff', ink: '#7342ce', text: DARK_CONTRAST_TEXT },
  pink: { fill: '#ffc4dc', ink: '#c73b7e', text: DARK_CONTRAST_TEXT },
  // Row 2: FigJam bold / vivid tones
  black: { fill: '#222638', ink: '#121420', text: '#ffffff', bold: true },
  'gray-bold': { fill: '#666d82', ink: '#464c5e', text: '#ffffff', bold: true },
  'red-bold': { fill: '#e5484d', ink: '#b42329', text: '#ffffff', bold: true },
  'orange-bold': { fill: '#f07c24', ink: '#c0550a', text: '#ffffff', bold: true },
  'yellow-bold': { fill: '#f2b824', ink: '#b58107', text: DARK_CONTRAST_TEXT, bold: true },
  'green-bold': { fill: '#1f9d63', ink: '#136e44', text: '#ffffff', bold: true },
  'teal-bold': { fill: '#0d9488', ink: '#08675f', text: '#ffffff', bold: true },
  'blue-bold': { fill: '#2f74e0', ink: '#1c50a8', text: '#ffffff', bold: true },
  'purple-bold': { fill: '#7c4dff', ink: '#572bc7', text: '#ffffff', bold: true },
  'pink-bold': { fill: '#db3f8c', ink: '#a62364', text: '#ffffff', bold: true },
};

export interface BoxVisuals {
  fill: string;
  ink: string;
  border: string;
  text: string;
  fillStyle: FillStyle;
  borderStyle: BorderStyle;
  textAlign: TextAlign;
}

export function resolveBoxVisuals(element: ColoredBoxElement): BoxVisuals {
  const token = palette[element.color];
  if (element.type === 'shape') {
    const fillStyle: FillStyle = element.fillStyle ?? 'solid';
    const borderStyle: BorderStyle = element.borderStyle ?? 'solid';
    const border = element.borderColor ? palette[element.borderColor].ink : token.ink;
    const text = fillStyle === 'soft' || fillStyle === 'none' ? DARK_CONTRAST_TEXT : token.text;
    return {
      fill: token.fill,
      ink: token.ink,
      border,
      text,
      fillStyle,
      borderStyle,
      textAlign: element.textAlign ?? 'center',
    };
  }
  const textAlign: TextAlign = element.type === 'section' ? 'left' : (element.textAlign ?? 'left');
  return {
    fill: token.fill,
    ink: token.ink,
    border: token.ink,
    text: token.text,
    fillStyle: 'solid',
    borderStyle: 'solid',
    textAlign,
  };
}

export function resolveConnectorStroke(
  edge: Pick<ConnectorElement, 'strokeStyle' | 'strokeWidth'>,
  selected = false,
): { width: number; dashArray?: string } {
  const weight = edge.strokeWidth;
  const width =
    (typeof weight === 'number' ? weight : weight === 'thick' ? 4 : 2) + (selected ? 1 : 0);
  const dashArray =
    edge.strokeStyle === 'dotted'
      ? '0 ' + width * 3
      : edge.strokeStyle === 'dashed'
        ? width >= 4
          ? '11 8'
          : '8 6'
        : undefined;
  return { width, dashArray };
}
