import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// WCAG AA check over token pairs (BL-010). Parses theme/tokens.css directly so the test fails if a token regresses.
const css = readFileSync(join(__dirname, '../src/renderer/src/theme/tokens.css'), 'utf8')

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2]
  return out
}

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function ratio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const TEXT = ['text-1', 'text-2', 'text-3', 'accent', 'success', 'warn', 'danger', 'info', 'tint-1', 'tint-2', 'tint-3', 'tint-4', 'tint-5', 'tint-6', 'shiki-foreground',
  'shiki-token-constant', 'shiki-token-string', 'shiki-token-comment', 'shiki-token-keyword',
  'shiki-token-parameter', 'shiki-token-function', 'shiki-token-punctuation']
const BG = ['bg', 'bg-sidebar', 'surface-1', 'surface-2']

describe.each([
  ['dark', ":root[data-theme='dark']"],
  ['light', ":root[data-theme='light']"],
])('%s theme contrast', (_name, sel) => {
  const t = block(sel)
  it('parses the expected tokens', () => {
    for (const k of [...TEXT, ...BG, 'text-on-accent']) expect(t[k], k).toMatch(/^#/)
  })
  for (const fg of TEXT)
    for (const bg of BG)
      it(`${fg} on ${bg} ≥ 4.5`, () => expect(ratio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5))
  it('text-on-accent on accent ≥ 4.5', () => expect(ratio(t['text-on-accent'], t.accent)).toBeGreaterThanOrEqual(4.5))
})
