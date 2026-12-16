import type { ColorToken } from '../../shared';

export const palette: Record<
  ColorToken,
  { fill: string; ink: string; text: string; bold?: boolean }
> = {
  // Row 1: FigJam light / pastel tones
  white: { fill: '#ffffff', ink: '#8b92a6', text: '#1e2238' },
  gray: { fill: '#e6e8f0', ink: '#555c70', text: '#1e2238' },
  red: { fill: '#ffc7c2', ink: '#cf363c', text: '#1e2238' },
  orange: { fill: '#ffc899', ink: '#c95c16', text: '#1e2238' },
  yellow: { fill: '#ffea89', ink: '#a77009', text: '#1e2238' },
  green: { fill: '#b1edcc', ink: '#178359', text: '#1e2238' },
  teal: { fill: '#a3ece4', ink: '#0d7d74', text: '#1e2238' },
  blue: { fill: '#bfdfff', ink: '#2361be', text: '#1e2238' },
  purple: { fill: '#d6c6ff', ink: '#7342ce', text: '#1e2238' },
  pink: { fill: '#ffc4dc', ink: '#c73b7e', text: '#1e2238' },
  // Row 2: FigJam bold / vivid tones
  black: { fill: '#222638', ink: '#121420', text: '#ffffff', bold: true },
  'gray-bold': { fill: '#666d82', ink: '#464c5e', text: '#ffffff', bold: true },
  'red-bold': { fill: '#e5484d', ink: '#b42329', text: '#ffffff', bold: true },
  'orange-bold': { fill: '#f07c24', ink: '#c0550a', text: '#ffffff', bold: true },
  'yellow-bold': { fill: '#f2b824', ink: '#b58107', text: '#1e2238', bold: true },
  'green-bold': { fill: '#1f9d63', ink: '#136e44', text: '#ffffff', bold: true },
  'teal-bold': { fill: '#0d9488', ink: '#08675f', text: '#ffffff', bold: true },
  'blue-bold': { fill: '#2f74e0', ink: '#1c50a8', text: '#ffffff', bold: true },
  'purple-bold': { fill: '#7c4dff', ink: '#572bc7', text: '#ffffff', bold: true },
  'pink-bold': { fill: '#db3f8c', ink: '#a62364', text: '#ffffff', bold: true },
};
