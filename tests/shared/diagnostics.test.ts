import { describe, expect, it } from 'vitest';
import { findBoardDiagnostics } from '../../src/shared';
import { boardWith, connector, section, sticky } from './helpers';

describe('findBoardDiagnostics', () => {
  it('detects overlap, outside-section, connector crossing, and text overflow', () => {
    const board = boardWith(
      section('sec', { x: 0, y: 0, width: 300, height: 200 }),
      // Inside sec, overlaps with b
      sticky('a', { x: 20, y: 60, width: 140, height: 100, text: 'Box A', sectionId: 'sec' }),
      sticky('b', { x: 100, y: 80, width: 140, height: 100, text: 'Box B', sectionId: 'sec' }),
      // Outside sec bounds
      sticky('out', { x: 400, y: 60, width: 140, height: 80, text: 'Escaped', sectionId: 'sec' }),
      // Connector from left to right passing directly through middle obstacle
      sticky('left', { x: 0, y: 400, width: 160, height: 120, text: 'Left' }),
      sticky('mid', { x: 240, y: 400, width: 160, height: 120, text: 'Middle' }),
      sticky('right', { x: 480, y: 400, width: 160, height: 120, text: 'Right' }),
      connector('edge', 'left', 'right', { routing: 'straight' }),
      // Undersized text
      sticky('ovf', {
        x: 0,
        y: 600,
        width: 140,
        height: 40,
        text: 'あいうえおかきくけこさしすせそたちつてと',
      }),
    );

    const warnings = findBoardDiagnostics(board);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TEXT_OVERFLOW', id: 'ovf' }),
        expect.objectContaining({ code: 'OVERLAP', ids: ['a', 'b'] }),
        { code: 'OUTSIDE_SECTION', id: 'out', sectionId: 'sec' },
        { code: 'CONNECTOR_CROSSING', id: 'edge', boxIds: ['mid'] },
      ]),
    );

    // Scoped to touched ids ignores untouched issues.
    expect(findBoardDiagnostics(board, ['left'])).toEqual([
      { code: 'CONNECTOR_CROSSING', id: 'edge', boxIds: ['mid'] },
    ]);
    expect(findBoardDiagnostics(board, ['ovf'])).toEqual([
      expect.objectContaining({ code: 'TEXT_OVERFLOW', id: 'ovf' }),
    ]);
  });

  it('does not flag intentional visual layering: empty shape frames, sections, or image callouts', () => {
    const board = boardWith(
      {
        op: 'upsert',
        element: {
          id: 'frame',
          type: 'shape',
          shape: 'rounded',
          fillStyle: 'soft',
          borderStyle: 'dashed',
          borderColor: 'blue-bold',
          text: '',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'frame_hdr',
          type: 'text',
          text: 'Boundary Frame',
          x: 16,
          y: 12,
          width: 240,
        },
      },
      sticky('card', { x: 20, y: 60, width: 200, height: 120, text: 'Card inside frame' }),
      {
        op: 'upsert',
        element: {
          id: 'shot',
          type: 'image',
          assetId: '0123456789abcdef0123456789abcdef.png',
          naturalWidth: 800,
          naturalHeight: 600,
          x: 500,
          y: 0,
          width: 400,
          height: 300,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'callout',
          type: 'text',
          text: 'Annotation on screenshot',
          x: 540,
          y: 40,
          width: 260,
          height: 36,
        },
      },
      connector('c_ok', 'card', 'callout', {
        start: { kind: 'box', id: 'card', side: 'right' },
        end: { kind: 'box', id: 'callout', side: 'left' },
      }),
    );

    expect(findBoardDiagnostics(board)).toEqual([]);
  });

  it('detects LABEL_OVERLAP when a connector label still collides with a box or another wire', () => {
    const board = boardWith(
      sticky('a', { x: 0, y: 0, width: 160, height: 120, text: 'A' }),
      sticky('b', { x: 180, y: 0, width: 160, height: 120, text: 'B' }),
      // Only a 20px gap between a and b, so a wide label inevitably covers a/b even after sliding.
      connector('ab', 'a', 'b', {
        routing: 'straight',
        start: { kind: 'box', id: 'a', side: 'right' },
        end: { kind: 'box', id: 'b', side: 'left' },
        label: 'Very long connector label that overlaps adjacent boxes',
      }),
    );

    const warnings = findBoardDiagnostics(board, ['ab']);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'LABEL_OVERLAP',
          id: 'ab',
          targets: expect.arrayContaining(['a', 'b']),
        }),
      ]),
    );
  });
});
