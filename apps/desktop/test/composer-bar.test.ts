import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BAR, planComposerBar, shortModelName, type ComposerBarInput } from '../src/renderer/src/lib/composer-bar'
import { CHAT_MIN, CHAT_TIGHT, clampPanelWidth, fitPanelWidth, PANEL_MIN, PANEL_TIGHT, panelRoom } from '../src/renderer/src/lib/panel-width'

const input = (width: number, o: Partial<ComposerBarInput> = {}): ComposerBarInput => ({
  width,
  mode: 'Accept edits',
  model: 'claude-sonnet-4-5-20250929',
  think: 'High',
  ring: '00%',
  usage: '12.4k tokens · $0.0412',
  deliver: false,
  ...o,
})
const key = (p: ReturnType<typeof planComposerBar>) =>
  [
    p.usage ? '' : 'nousage',
    p.deliverKeys ? '' : 'nokeys',
    p.modeCompact ? 'mode' : '',
    p.ringBare ? 'bare' : '',
    p.showSkill === false ? 'noskill' : '',
    p.showNoRemember === false ? 'nonr' : '',
    p.showScreen === false ? 'noscreen' : '',
    p.showMemory === false ? 'nomem' : '',
    p.thinkCompact ? 'think' : '',
    p.modelMax !== null ? 'ellipsis' : '',
    p.modelName ? '' : 'noname',
  ]
    .filter(Boolean)
    .join('+')

describe('planComposerBar (BL-102b)', () => {
  it('shows everything when the row is wide or not measured yet', () => {
    const full = {
      usage: true,
      deliverKeys: true,
      modeCompact: false,
      thinkCompact: false,
      modelName: true,
      modelMax: null,
      showSkill: true,
      showScreen: true,
      showMemory: true,
      showNoRemember: true,
      ringBare: false,
    }
    expect(planComposerBar(input(900))).toEqual(full)
    expect(planComposerBar(input(0))).toEqual(full)
  })

  it('degrades in order: token readout, mode label, bare ring, effort label (t246u: the 「model · level」 pill keeps its words longest), model name ellipsis, model name', () => {
    const seen: string[] = []
    for (let w = 900; w >= 120; w -= 4) {
      const k = key(planComposerBar(input(w)))
      if (seen.at(-1) !== k) seen.push(k)
    }
    expect(seen).toEqual([
      '',
      'nousage',
      'nousage+nokeys+mode',
      'nousage+nokeys+mode+bare',
      'nousage+nokeys+mode+bare+think',
      'nousage+nokeys+mode+bare+think+ellipsis',
      'nousage+nokeys+mode+bare+think+noname',
    ])
  })

  it('drops the Queue/Steer key hints before the mode label while the agent works', () => {
    const seen: string[] = []
    for (let w = 1200; w >= 200; w -= 2) {
      const k = key(planComposerBar(input(w, { deliver: true })))
      if (seen.at(-1) !== k) seen.push(k)
    }
    expect(seen.slice(0, 4)).toEqual(['', 'nousage', 'nousage+nokeys', 'nousage+nokeys+mode'])
  })

  it('keeps the model chip inside a ~320px row (the clipped case from BL-102)', () => {
    const p = planComposerBar(input(323, { model: 'scripted', think: '', mode: 'Ask', usage: '1.1k tokens' }))
    expect(p.usage).toBe(false)
    expect(p.modelName).toBe(true)
    expect(p.modelMax).toBeNull()
  })

  it('ellipsizes long model names into the room that is left, never below the minimum', () => {
    for (let w = 200; w <= 420; w += 5) {
      const p = planComposerBar(input(w))
      if (p.modelMax !== null) {
        expect(p.modelMax).toBeGreaterThanOrEqual(BAR.modelMin)
        expect(p.modelMax).toBeLessThanOrEqual(BAR.modelCap)
      }
    }
    expect(planComposerBar(input(330)).modelMax).not.toBeNull()
    expect(planComposerBar(input(200)).modelName).toBe(false)
  })

  it('a short model name never needs the ellipsis', () => {
    for (let w = 120; w <= 600; w += 3) expect(planComposerBar(input(w, { model: 'o3', think: '' })).modelMax).toBeNull()
  })

  it('overflows skill then privacy then screen as the row shrinks (Codex-like)', () => {
    const rich = (w: number) =>
      planComposerBar(
        input(w, {
          model: 'scripted',
          think: '',
          mode: 'Ask',
          sandbox: 'Sandboxed',
          memory: 'Memory',
          screen: 'Screen',
          skill: 'Skills',
          noRemember: true,
          usage: '1.6k tokens',
        }),
      )
    expect(rich(900).showSkill).toBe(true)
    expect(rich(900).showScreen).toBe(true)
    expect(rich(900).showNoRemember).toBe(true)
    expect(rich(900).modeCompact).toBe(false)
    // mid: icons only, extras still on the bar
    const mid = rich(420)
    expect(mid.modeCompact).toBe(true)
    // very narrow: extras fold into +
    const tight = rich(280)
    expect(tight.showSkill).toBe(false)
    expect(tight.showNoRemember).toBe(false)
    expect(tight.showScreen).toBe(false)
  })
})

describe('composer toolbar at narrow widths (t189u)', () => {
  const owner = (w: number) => input(w, { model: shortModelName('Qwen3.8-Flash-Next-Vision'), think: 'High', mode: 'Auto', ring: '12%', usage: '', mic: true, effortChip: true, screen: 'Screen', noRemember: true })
  it('short display names drop the vendor prefix and variant tail', () => {
    expect(shortModelName('Qwen3.8-Flash-Next-Vision')).toBe('Qwen3.8 Flash')
    expect(shortModelName('Qwen3.8 Flash Next')).toBe('Qwen3.8 Flash')
    expect(shortModelName('qwen/qwen3-coder')).toBe('qwen3-coder')
    expect(shortModelName('claude-sonnet-4-5-20250929')).toBe('claude-sonnet-4-5')
    expect(shortModelName('gemini-3.8-flash-preview')).toBe('gemini-3.8-flash')
    expect(shortModelName('o3-chat')).toBe('o3-chat')
  })
  it('never truncates the model name from 480px on, and the effort label folds before anything on the left', () => {
    for (const w of [480, 560, 720]) {
      const p = planComposerBar(owner(w))
      expect(p.modelName).toBe(true)
      expect(p.modelMax).toBeNull()
    }
    const p420 = planComposerBar(owner(420))
    expect(p420.thinkCompact).toBe(true)
    expect(p420.modelName).toBe(true)
  })
  it('the mic and send always keep their room (the plan fits at every width)', () => {
    for (const w of [360, 420, 480, 560, 720]) {
      const p = planComposerBar(owner(w))
      expect(p.modelName || p.modelMax === null).toBe(true)
      if (p.modelMax !== null) expect(p.modelMax).toBeGreaterThanOrEqual(BAR.modelMin)
    }
  })
})

describe('side panel vs the chat minimum (BL-102b)', () => {
  const SIDEBAR = 264
  it('leaves the chat column 440px whenever a 320px panel fits beside it', () => {
    for (const win of [1024, 1100, 1180, 1280, 1440, 1920]) {
      const want = Math.round(win * 0.46) // the browser panel's CSS default (46vw)
      const panel = fitPanelWidth(want, win, SIDEBAR)
      expect(win - SIDEBAR - panel).toBeGreaterThanOrEqual(CHAT_MIN)
      expect(panel).toBeGreaterThanOrEqual(PANEL_MIN)
    }
  })
  it('at 1180 the 543px browser panel gives way to 476px (the chat was 373px)', () => {
    expect(fitPanelWidth(543, 1180, SIDEBAR)).toBe(476)
  })
  it('in small windows the chat and the panel share the room', () => {
    // 900 (the window minimum): chat 340, panel 296
    expect(fitPanelWidth(440, 900, SIDEBAR)).toBe(296)
    expect(900 - SIDEBAR - fitPanelWidth(440, 900, SIDEBAR)).toBe(CHAT_TIGHT)
    // 1000: the panel keeps its 320 minimum, the chat gets 416
    expect(fitPanelWidth(360, 1000, SIDEBAR)).toBe(PANEL_MIN)
    // absurdly small: the panel never goes under its tight floor
    expect(panelRoom(500, SIDEBAR)).toBe(PANEL_TIGHT)
  })
  it('a narrower wanted width is kept as is', () => {
    expect(fitPanelWidth(360, 1440, SIDEBAR)).toBe(360)
  })
  it('drag clamping uses the same room', () => {
    expect(clampPanelWidth(5000, 1180, SIDEBAR)).toBe(panelRoom(1180, SIDEBAR))
    expect(clampPanelWidth(100, 900, SIDEBAR)).toBe(296)
  })
  it('styles.css mirrors panelRoom() and sizes both the column and the panel content with it', () => {
    const css = fs.readFileSync(path.join(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8')
    expect(css).toContain(`max(${PANEL_TIGHT}px, calc(100vw - var(--sidebar-w) - ${CHAT_MIN}px), min(${PANEL_MIN}px, calc(100vw - var(--sidebar-w) - ${CHAT_TIGHT}px)))`)
    expect(css).toMatch(/\.app\.with-panel \{\s*grid-template-columns: var\(--sidebar-w\) minmax\(0, 1fr\) var\(--panel-fit\);/)
    expect(css).toMatch(/\.side-panel-inner \{\s*width: var\(--panel-fit/)
  })
  it('the renderer CSP allows bundled data: fonts', () => {
    const html = fs.readFileSync(path.join(import.meta.dirname, '../src/renderer/index.html'), 'utf8')
    expect(html).toContain("font-src 'self' data:")
  })
})
