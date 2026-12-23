const paths = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  back: 'M20 12H4m7-7-7 7 7 7',
  close: 'M6 6l12 12M6 18 18 6',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-2 5 5 5',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  check: 'm4 13 5 5L20 6',
  undo: 'M9 5 3 11l6 6M4 11h11a5 5 0 0 1 0 10h-2',
  redo: 'm15 5 6 6-6 6m5-6H9a5 5 0 0 0 0 10h2',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m5-6h8v6H8z',
  select: 'M4 3 20 13l-7.5 1.5L9 21z',
  hand: 'M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6q0 6-6 6h-1q-4 0-6-3l-4-6a1.5 1.5 0 0 1 2.5-1.7L8 15z',
  sticky: 'M4 4h16v11l-5 5H4zM14 20v-6h6',
  rectangle: 'M3 5h18v14H3z',
  rounded: 'M8 4h8q5 0 5 5v6q0 5-5 5H8q-5 0-5-5V9q0-5 5-5z',
  ellipse: 'M21 12a9 8 0 1 1-18 0 9 8 0 1 1 18 0Z',
  diamond: 'm12 2 10 10-10 10L2 12Z',
  text: 'M5 8V4h14v4m-7-4v16m-4 0h8',
  section: 'M3 4h18v16H3zM3 9h18M6 6.5h2',
  connector: 'M6 19h4q2 0 2-2V7q0-2 2-2h7m-4-4 4 4-4 4M6 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  image: 'M3 5h18v14H3zM3 16l4-4 3 3 5-5 6 6M9.3 9a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 0 1 2.6 0Z',
  down: 'm6 9 6 6 6-6',
  grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
  LR: 'M2 8h5v8H2zm15-4h5v6h-5zm0 10h5v6h-5zM7 12h5m5-5h-5v10h5',
  TB: 'M8 2h8v5H8zM4 17h6v5H4zm10 0h6v5h-6zM12 7v5m-5 5v-5h10v5',
  folder: 'M3 6V4h7l2 3h9v13H3z',
};

export function Icon(props: { name: keyof typeof paths; size?: number; fill?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={props.size ?? 18}
      height={props.size ?? 18}
      viewBox="0 0 24 24"
      fill={props.fill ?? 'none'}
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[props.name]} />
    </svg>
  );
}

export function Logo() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
      <rect x="2" y="5" width="24" height="24" rx="6" fill="#30265c" transform="rotate(-9 14 17)" />
      <g transform="rotate(7 19 16)">
        <path d="M6 9Q6 3 12 3H26Q32 3 32 9V22L25 29H12Q6 29 6 23Z" fill="#7054f4" />
        <path d="M25 29V24Q25 22 27 22H32Z" fill="#c9c1ff" />
        <path
          d="M12 18Q16 7 17 15T26 11"
          fill="none"
          stroke="white"
          stroke-width="2.7"
          stroke-linecap="round"
        />
      </g>
    </svg>
  );
}
