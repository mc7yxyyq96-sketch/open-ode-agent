// BL-247: on the desktop a suggested lesson's title gets its own line (two lines at most) — always, not only when
// narrow — and the outcome is coloured: yellow for a retired match, red when it was not saved.
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { proposeRowTone, proposeRowWraps } from '../src/renderer/src/lib/propose-tool'
import { ToolRow } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8').replace(/\s*([{}:;,])\s*/g, '$1')

const tail = ' Only the user can approve it. Finish your answer normally.'
const OUT = {
  new: `Staged: rule "Dev server port" (this project). It becomes a candidate if this run ends well.${tail}`,
  active: `Staged: rule "Use pnpm" (all projects). It matches active lesson exp_b2c3d4e5; this run adds evidence.${tail}`,
  retired: `Staged: rule "Skip e2e" (this project). It matches retired lesson exp_e5f6a7b8 (the user retired it: "CI runs e2e"). It stays retired and unused unless the user brings it back; only propose it when this run clearly shows it is right.${tail}`,
  deleted: 'Not proposed: the user deleted a similar lesson before. Do not propose it again.',
}

const tool = (status: string, output?: string, isError = false) =>
  ({
    id: 'p1',
    name: 'ProposeExperience',
    input: { kind: 'rule', title: 'Unit tests need --run so the suite exits instead of hanging in watch mode', text: 'x', scope: 'project' },
    status,
    output,
    isError,
  }) as any

describe('BL-247 desktop: suggested lesson rows wrap', () => {
  it('always wraps ProposeExperience titles onto their own line', () => {
    expect(proposeRowWraps('ProposeExperience')).toBe(true)
    expect(proposeRowWraps('Read')).toBe(false)
    expect(proposeRowWraps(undefined)).toBe(false)
    setLangPref('en')
    for (const s of ['running', 'done', 'error'] as const) {
      const html = renderToStaticMarkup(createElement(ToolRow, { t: tool(s, s === 'done' ? OUT.new : s === 'error' ? 'Not proposed: too long' : undefined, s === 'error') }))
      expect(html).toContain('wrap2')
      expect(html).toContain('propose-row')
      expect(html).toContain('Unit tests need --run so the suite exits instead of hanging in watch mode')
    }
    // other tools stay one line
    const read = renderToStaticMarkup(createElement(ToolRow, { t: { id: 'r1', name: 'Read', input: { file_path: '/a/b.ts' }, status: 'done', output: 'x' } as any }))
    expect(read).not.toContain('wrap2')
  })

  it('colours the outcome by what came of it', () => {
    expect(proposeRowTone('done', OUT.new)).toBe('')
    expect(proposeRowTone('done', OUT.active)).toBe('')
    expect(proposeRowTone('done', OUT.retired)).toBe('warn')
    expect(proposeRowTone('done', OUT.deleted)).toBe('bad')
    expect(proposeRowTone('error', 'Not proposed: too long')).toBe('bad')
    expect(proposeRowTone('running', undefined)).toBe('')
    setLangPref('en')
    const retired = renderToStaticMarkup(createElement(ToolRow, { t: tool('done', OUT.retired) }))
    expect(retired).toContain('tone-warn')
    const deleted = renderToStaticMarkup(createElement(ToolRow, { t: tool('done', OUT.deleted) }))
    expect(deleted).toContain('tone-bad')
  })

  it('has the styles: title line wraps to two lines, tones colour the outcome', () => {
    expect(css).toMatch(/\.trow\.wrap2 \.trow-head\{[^}]*flex-wrap:wrap/)
    expect(css).toMatch(/\.trow\.wrap2 \.trow-arg\{[^}]*flex-basis:100%[^}]*-webkit-line-clamp:2/)
    expect(css).toMatch(/\.st\.tone-warn\{[^}]*var\(--warn\)/)
    expect(css).toMatch(/\.st\.tone-bad\{[^}]*var\(--danger\)/)
  })
})
