// Regression tests for two desktop UI layout bugs:
// 1. Answered AskUserQuestion card crushing the question text vertically when a long free-text answer is submitted.
// 2. Windows titleBarOverlay (51px) & macOS titlebar overlapping top-right/top-left controls of Extensions and other modal overlays.
// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { QuestionCard } from '../src/renderer/src/ui/Question'
import { setLangPref } from '../src/renderer/src/i18n'

const cssPath = path.resolve(import.meta.dirname, '../src/renderer/src/styles.css')
const css = () => fs.readFileSync(cssPath, 'utf8')

function ruleBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm')
  const match = source.match(re)
  return match ? match[1]! : ''
}

afterEach(() => setLangPref('en'))

describe('Bug #1: AnsweredQuestion long free-text answer layout', () => {
  it('renders header chip, wrapped question text span, and full free-text answer without truncation', () => {
    setLangPref('zh-CN')
    const longAnswer = '不改编技能，换成免费生图模型，或你给我编译一个属于我自己的生图模型，这个模型要有自动学习属性。'
    const questionText = '要在技能里加一道「出图前报价等确认」吗？'
    const html = renderToStaticMarkup(
      createElement(QuestionCard, {
        t: {
          kind: 'tool',
          id: 't-long-answer',
          name: 'AskUserQuestion',
          input: { questions: [{ header: '出图确认', question: questionText, options: [{ label: '加确认' }] }] },
          status: 'done',
          question: {
            requestId: 'q-long',
            questions: [{ header: '出图确认', question: questionText, options: [{ label: '加确认' }] }],
            reply: { answers: [{ selected: [], text: longAnswer }] },
          },
        } as any,
      }),
    )

    expect(html).toContain('你的回答')
    expect(html).toContain('class="q-chip">出图确认</span>')
    expect(html).toContain(`class="q-qtext">${questionText}</span>`)
    expect(html).toContain(`class="q-ans">“${longAnswer}”</span>`)
  })

  it('uses flex-wrap row layout instead of minmax(0,1fr) auto grid so long answers never crush the question column', () => {
    const src = css()
    const row = ruleBlock(src, '.q-row')
    expect(row).toBeTruthy()
    expect(row).not.toMatch(/grid-template-columns\s*:\s*minmax\(0,\s*1fr\)\s+auto/)
    expect(row).toMatch(/display\s*:\s*flex/)
    expect(row).toMatch(/flex-wrap\s*:\s*wrap/)
    expect(row).toMatch(/justify-content\s*:\s*space-between/)

    const dt = ruleBlock(src, '.q-row dt')
    expect(dt).toMatch(/flex\s*:\s*1\s+1\s+240px/)
    expect(dt).toMatch(/min-width\s*:\s*0/)
    expect(dt).toMatch(/align-items\s*:\s*flex-start/)

    const qtext = ruleBlock(src, '.q-qtext')
    expect(qtext).toMatch(/min-width\s*:\s*0/)
    expect(qtext).toMatch(/overflow-wrap\s*:\s*anywhere/)

    const dd = ruleBlock(src, '.q-row dd')
    expect(dd).toMatch(/max-width\s*:\s*100%/)
    expect(dd).toMatch(/min-width\s*:\s*0/)
  })

  it('lets .q-ans wrap onto multiple lines instead of locking a 22px single-line pill', () => {
    const src = css()
    const ans = ruleBlock(src, '.q-ans')
    expect(ans).toBeTruthy()
    expect(ans).not.toMatch(/(?:^|[;\s])height\s*:\s*22px/)
    expect(ans).toMatch(/min-height\s*:\s*22px/)
    expect(ans).toMatch(/max-width\s*:\s*100%/)
    expect(ans).toMatch(/white-space\s*:\s*normal/)
    expect(ans).toMatch(/overflow-wrap\s*:\s*anywhere/)
  })
})

describe('Bug #2: Modal overlays clear Windows titleBarOverlay & macOS titlebar chrome', () => {
  it('defines --chrome-overlay-top for windows and mac chrome using --header-h and titlebar-area-height', () => {
    const src = css()
    expect(src).toMatch(
      /:root\[data-chrome='windows'\],\s*:root\[data-chrome='mac'\]\s*\{[^}]*--chrome-overlay-top\s*:\s*calc\(max\(var\(--header-h\),\s*env\(titlebar-area-height,\s*0px\)\)\s*\+\s*6px\)/,
    )
  })

  it('pushes .ext-overlay and every top-anchored overlay below --chrome-overlay-top with viewport-safe heights', () => {
    const src = css()
    // Generic overlay fallback keeps lower specificity via :where() so .ext-overlay / .rv-overlay / .ud-overlay / .fsk-overlay win
    expect(src).toMatch(
      /:root\[data-chrome='windows'\]\s+\.overlay:where\(:not\(\.forced-update-screen,\s*\.mac-move-overlay\)\),\s*:root\[data-chrome='mac'\]\s+\.overlay:where\(:not\(\.forced-update-screen,\s*\.mac-move-overlay\)\)\s*\{[^}]*padding-top\s*:\s*max\(14vh,\s*var\(--chrome-overlay-top\)\)/,
    )

    // Extensions & shared ext-page overlays
    expect(src).toMatch(
      /:root\[data-chrome='windows'\]\s+\.overlay\.ext-overlay,\s*:root\[data-chrome='mac'\]\s+\.overlay\.ext-overlay\s*\{[^}]*padding-top\s*:\s*max\(4vh,\s*var\(--chrome-overlay-top\)\)/,
    )
    expect(src).toMatch(
      /:root\[data-chrome='windows'\]\s+\.overlay\.ext-overlay\s*>\s*\.ext-page,\s*:root\[data-chrome='mac'\]\s+\.overlay\.ext-overlay\s*>\s*\.ext-page\s*\{[^}]*height\s*:\s*min\(760px,\s*calc\(100vh\s*-\s*max\(4vh,\s*var\(--chrome-overlay-top\)\)\s*-\s*16px\)\)/,
    )
    expect(src).toMatch(
      /:root\[data-chrome='windows'\]\s+\.overlay\.ext-overlay\s*>\s*\.ext-page:is\(\.about-page,\s*\.ci-page\),\s*:root\[data-chrome='mac'\]\s+\.overlay\.ext-overlay\s*>\s*\.ext-page:is\(\.about-page,\s*\.ci-page\)\s*\{[^}]*height\s*:\s*auto/,
    )

    // Review, Usage/Schedules/Evals, FlowSkill, Sketch, Feedback/Licenses, MacMove, and expanded widgets
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.rv-overlay[\s\S]*?padding-top\s*:\s*max\(3vh,\s*var\(--chrome-overlay-top\)\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.ud-overlay[\s\S]*?padding-top\s*:\s*max\(6vh,\s*var\(--chrome-overlay-top\)\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.fsk-overlay[\s\S]*?padding-top\s*:\s*max\(4vh,\s*var\(--chrome-overlay-top\)\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.sk-overlay[\s\S]*?padding\s*:\s*var\(--chrome-overlay-top\)\s+24px\s+20px/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.fb-overlay[\s\S]*?padding-top\s*:\s*var\(--chrome-overlay-top\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.fb-overlay\s*>\s*\.fb[\s\S]*?max-height\s*:\s*calc\(100vh\s*-\s*var\(--chrome-overlay-top\)\s*-\s*16px\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.onb-overlay[\s\S]*?padding-top\s*:\s*var\(--chrome-overlay-top\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.overlay\.onb-overlay\s*>\s*\.onb[\s\S]*?max-height\s*:\s*calc\(100vh\s*-\s*var\(--chrome-overlay-top\)\s*-\s*16px\)/)
    expect(src).toMatch(/:root\[data-chrome='windows'\]\s+\.widget\.expanded[\s\S]*?top\s*:\s*max\(5vh,\s*var\(--chrome-overlay-top\)\)/)
  })

  it('keeps short-window Connections modal clear of native chrome on Windows/macOS while preserving Linux fallback', () => {
    const src = css()
    const mediaMatch = src.match(/@media \(max-height: 640px\)\s*\{([\s\S]*?)\n\}/)
    expect(mediaMatch).toBeTruthy()
    const body = mediaMatch![1]!
    expect(body).toMatch(/\.ext-overlay:has\(\.conn-page\)\s*\{[^}]*padding-top\s*:\s*var\(--chrome-overlay-top,\s*12px\)/)
    expect(body).toMatch(/\.conn-page\s*\{[^}]*height\s*:\s*calc\(100vh\s*-\s*var\(--chrome-overlay-top,\s*12px\)\s*-\s*12px\)/)
  })

  it('prevents .ext-head search and action buttons from shrinking or clipping on narrow windows', () => {
    const src = css()
    const extTitle = ruleBlock(src, '.ext-title')
    expect(extTitle).toMatch(/min-width\s*:\s*0/)
    const extSearch = ruleBlock(src, '.ext-search')
    expect(extSearch).toMatch(/flex\s*:\s*0\s+1\s+260px/)
    expect(extSearch).toMatch(/min-width\s*:\s*140px/)
    expect(src).toMatch(/\.ext-head\s*>\s*\.btn,\s*\.ext-head\s*>\s*\.icon-btn\s*\{[^}]*flex\s*:\s*none[^}]*white-space\s*:\s*nowrap/)
  })

  it('adds zero hardcoded hex/rgb/hsl colors in the chrome overlay clearance section', () => {
    const src = css()
    const marker = '/* ---------- modal overlay clearance for native window chrome'
    const idx = src.indexOf(marker)
    expect(idx).toBeGreaterThan(-1)
    const section = src.slice(idx)
    expect(section).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(section).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
  })
})
