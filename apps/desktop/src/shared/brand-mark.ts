// BL-110: the Ode Agent mark. One original shape: a rounded speech bubble (the app is a conversation) with a ring —
// the "O" of Ode — cut out of it. The cut-out is a real hole (even-odd fill), so the mark shows whatever sits behind
// it and reads on light and dark backgrounds. Drawn on a 24-unit grid; the ring is 2.4 units wide, so it stays open at
// 16px. Used by the sidebar, the welcome screen, About and the packaged-app icons (build/icon.svg → scripts/make-icons.mjs).

/** Bubble outline: rounded body (2.5–21.5 × 3–18.5, r 5) with a tail at the bottom left. */
export const MARK_BUBBLE =
  'M7.5 3h9a5 5 0 0 1 5 5v5.5a5 5 0 0 1-5 5h-6.1l-4.1 3.3c-.4.3-.9 0-.9-.4v-3.1a5 5 0 0 1-2.9-4.8V8a5 5 0 0 1 5-5z'
/** The "O": outer circle (r 4.4, cut out of the bubble). */
export const MARK_O_OUTER = 'M12 6.35a4.4 4.4 0 1 0 0 8.8a4.4 4.4 0 1 0 0-8.8z'
/** The "O": inner circle (r 2, filled again), leaving a 2.4-unit ring. */
export const MARK_O_INNER = 'M12 8.75a2 2 0 1 0 0 4a2 2 0 1 0 0-4z'
/** Everything in one path; paint it with fill-rule="evenodd". */
export const MARK_PATH = `${MARK_BUBBLE}${MARK_O_OUTER}${MARK_O_INNER}`
export const MARK_VIEWBOX = '0 0 24 24'
/** Brand gradient (the dark-theme --brand-a / --brand-b), used where CSS tokens are not available. */
export const MARK_COLORS = { a: '#8b97ff', b: '#c58bff', tile: ['#1d1f27', '#111216'] as const }

/**
 * The app-icon SVG: the mark in the brand gradient on a dark rounded tile (the holes show the tile).
 * `size` is the viewBox edge (512 for build/icon.svg). `small` is the variant for 16–32px
 * icons (tabs, taskbar, title bar): a full-bleed tile and a larger mark, so the ring stays open.
 */
export function appIconSvg(size = 512, { small = false }: { small?: boolean } = {}): string {
  const k = size / 512
  const n = (v: number) => +(v * k).toFixed(2)
  const scale = +(((small ? 19.5 : 14.5) * k).toFixed(4))
  const inset = small ? 0 : 24
  const edge = 512 - 2 * inset
  const rx = small ? 112 : 104
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">`,
    `  <!-- Ode Agent app icon (BL-110${small ? ', small sizes' : ''}). Generated from apps/desktop/src/shared/brand-mark.ts by scripts/make-icons.mjs; do not edit. -->`,
    '  <defs>',
    '    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">',
    `      <stop offset="0" stop-color="${MARK_COLORS.tile[0]}"/>`,
    `      <stop offset="1" stop-color="${MARK_COLORS.tile[1]}"/>`,
    '    </linearGradient>',
    '    <linearGradient id="mark" x1="0" y1="0" x2="1" y2="1">',
    `      <stop offset="0" stop-color="${MARK_COLORS.a}"/>`,
    `      <stop offset="1" stop-color="${MARK_COLORS.b}"/>`,
    '    </linearGradient>',
    '    <radialGradient id="glow" cx="0.35" cy="0.3" r="0.8">',
    `      <stop offset="0" stop-color="${MARK_COLORS.a}" stop-opacity="0.28"/>`,
    `      <stop offset="1" stop-color="${MARK_COLORS.a}" stop-opacity="0"/>`,
    '    </radialGradient>',
    '  </defs>',
    `  <rect x="${n(inset)}" y="${n(inset)}" width="${n(edge)}" height="${n(edge)}" rx="${n(rx)}" fill="url(#tile)"/>`,
    `  <rect x="${n(inset)}" y="${n(inset)}" width="${n(edge)}" height="${n(edge)}" rx="${n(rx)}" fill="url(#glow)"/>`,
    `  <rect x="${n(inset + 1.5)}" y="${n(inset + 1.5)}" width="${n(edge - 3)}" height="${n(edge - 3)}" rx="${n(rx - 1.5)}" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="${n(3)}"/>`,
    // the mark's optical centre is a little above the grid centre (the tail hangs below), so nudge it down
    `  <g transform="translate(${n(256)} ${n(262)}) scale(${scale}) translate(-12 -12.4)">`,
    `    <path d="${MARK_PATH}" fill="url(#mark)" fill-rule="evenodd"/>`,
    '  </g>',
    '</svg>',
    '',
  ].join('\n')
}
