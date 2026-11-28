// BL-110: the Ode Agent mark. One shared shape (src/shared/brand-mark.ts) drives the sidebar/rail/welcome/About marks
// and the packaged-app icons; the generated files must not drift from it.
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MARK_BUBBLE, MARK_COLORS, MARK_O_INNER, MARK_O_OUTER, MARK_PATH, appIconSvg } from '../src/shared/brand-mark'

const ROOT = resolve(import.meta.dirname, '../../..')
const DESKTOP = resolve(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const OLD_HEXAGON = 'M12 2.5 21 7.5v9L12 21.5 3 16.5v-9z'

/** centre and radius of a circle path written as `M cx (cy-r) a r r ...` */
function circle(d: string) {
  const m = /^M(-?[\d.]+) (-?[\d.]+)a(-?[\d.]+)/.exec(d)!
  const r = Number(m[3])
  return { cx: Number(m[1]), cy: Number(m[2]) + r, r }
}

function pngSize(file: string) {
  const b = readFileSync(file)
  expect(b.subarray(1, 4).toString()).toBe('PNG')
  return [b.readUInt32BE(16), b.readUInt32BE(20)]
}

describe('Ode Agent mark (BL-110)', () => {
  it('geometry: the ring sits inside the bubble body with room to spare and stays thick enough for 16px', () => {
    expect(MARK_PATH).toBe(MARK_BUBBLE + MARK_O_OUTER + MARK_O_INNER)
    const body = { x0: 2.5, x1: 21.5, y0: 3, y1: 18.5 }
    const o = circle(MARK_O_OUTER)
    const i = circle(MARK_O_INNER)
    expect(o.cx).toBe(i.cx)
    expect(o.cy).toBe(i.cy)
    expect(o.cx - o.r).toBeGreaterThanOrEqual(body.x0 + 2)
    expect(o.cx + o.r).toBeLessThanOrEqual(body.x1 - 2)
    expect(o.cy - o.r).toBeGreaterThanOrEqual(body.y0 + 2)
    expect(o.cy + o.r).toBeLessThanOrEqual(body.y1 - 2)
    expect(o.r - i.r).toBeGreaterThanOrEqual(1.9) // ≥ 1.25px at 16px
    expect(Math.abs(o.cx - (body.x0 + body.x1) / 2)).toBeLessThanOrEqual(0.5)
  })

  it('build/icon.svg is generated from the shared mark (run scripts/make-icons.mjs)', () => {
    expect(read('apps/desktop/build/icon.svg')).toBe(appIconSvg(512))
    for (const svg of [appIconSvg(512), appIconSvg(64), appIconSvg(512, { small: true })]) {
      expect(svg).toContain(`d="${MARK_PATH}"`)
      expect(svg).toContain('fill-rule="evenodd"')
    }
    // the small variant is full-bleed with a bigger mark
    expect(appIconSvg(512, { small: true })).toMatch(/<rect x="0" y="0" width="512" height="512"/)
    expect(appIconSvg(512, { small: true })).toMatch(/scale\(19\.5\)/)
    expect(appIconSvg(512)).toMatch(/scale\(14\.5\)/)
  })

  it('packaged icons exist at every standard size', () => {
    for (const s of [16, 32, 48, 64, 128, 256, 512]) expect(pngSize(join(DESKTOP, 'build/icons', `${s}x${s}.png`))).toEqual([s, s])
    expect(pngSize(join(DESKTOP, 'build/icon.png'))).toEqual([512, 512])
    const ico = readFileSync(join(DESKTOP, 'build/icon.ico'))
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(7) // 16, 24, 32, 48, 64, 128, 256
  })

  it('OdeMark renders the shared path with even-odd holes, a unique gradient per instance, or currentColor', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement, Fragment } = await import('react')
    const { OdeMark } = await import('../src/renderer/src/ui/OdeMark')
    const two = renderToStaticMarkup(createElement(Fragment, null, createElement(OdeMark), createElement(OdeMark, { size: 34 })))
    expect(two.split(`d="${MARK_PATH}"`).length - 1).toBe(2)
    expect(two).toContain('fill-rule="evenodd"')
    const ids = [...two.matchAll(/linearGradient id="([^"]+)"/g)].map((m) => m[1])
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(two).toContain(`url(#${id})`)
    const solid = renderToStaticMarkup(createElement(OdeMark, { tone: 'solid', size: 26 }))
    expect(solid).toContain('fill="currentColor"')
    expect(solid).not.toContain('linearGradient')
    expect(solid).toContain('width="26"')
  })

  it('sidebar, rail, welcome hero and About use the mark; the old hexagon is gone from shipped sources', () => {
    const ui = (f: string) => read(`apps/desktop/src/renderer/src/ui/${f}`)
    expect(ui('Sidebar.tsx').match(/<OdeMark size=\{18\} \/>/g)).toHaveLength(2)
    expect(ui('Welcome.tsx').match(/<div className="hero-mark" aria-hidden>\s*<OdeMark/g)).toHaveLength(2)
    expect(ui('About.tsx')).toMatch(/<span className="about-logo" aria-hidden>\s*<OdeMark/)
    const hits: string[] = []
    const walk = (p: string): string[] => (statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => (n === 'node_modules' ? [] : walk(join(p, n)))) : [p])
    for (const dir of ['apps/desktop/src', 'apps/desktop/build', 'packages/server/src'])
      for (const f of walk(join(ROOT, dir))) if (/\.(tsx?|svg|css|html)$/.test(f) && readFileSync(f, 'utf8').includes(OLD_HEXAGON)) hits.push(f)
    expect(hits).toEqual([])
  })

  it('the About icon tokens match the packaged icon colours', () => {
    const tokens = read('apps/desktop/src/renderer/src/theme/tokens.css')
    const v = (n: string) => tokens.match(new RegExp(`--${n}: (#[0-9a-f]+);`))?.[1]
    expect([v('logo-a'), v('logo-b'), v('logo-tile-a'), v('logo-tile-b')]).toEqual([MARK_COLORS.a, MARK_COLORS.b, ...MARK_COLORS.tile])
  })

  it('dev windows on Linux/Windows get the icon (packaged builds take it from the installer)', () => {
    const main = read('apps/desktop/src/main/index.ts')
    expect(main).toMatch(/!app\.isPackaged && process\.platform !== 'darwin' \? \{ icon: join\(here, '\.\.\/\.\.\/build\/icons\/256x256\.png'\) \}/)
    expect(existsSync(join(DESKTOP, 'build/icons/256x256.png'))).toBe(true)
  })
})
