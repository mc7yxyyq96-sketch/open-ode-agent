import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { planBrief } from '../../../packages/core/src/agents/plan'
import { FOOTER_RE, localizeBrief, localizeReport, localizeSkipped, localizeToolOutput, SERVER_ERRORS, serverError } from '../src/renderer/src/lib/core-text'

afterEach(() => _resetLocale({ pref: 'en' }))
const zh = () => _resetLocale({ pref: 'zh-CN' })

const footer = '[build agent · done · 2 tool calls · 3.3k tokens · 1.6s · session 0f3a9c1e-1111-2222-3333-444455556666]'
const report = `Fixed the rounding in src/cart.mjs.\n\n${footer}`

describe('core text in the UI language', () => {
  it('leaves everything byte-identical in English', () => {
    const brief = planBrief('Add a test', [{ id: 'fix', role: 'build', description: 'fix rounding', status: 'done', report } as never], ['test passes'])
    expect(localizeReport(report)).toBe(report)
    expect(localizeBrief(brief)).toBe(brief)
    expect(localizeToolOutput('Wrote 8 lines to a.mjs')).toBe('Wrote 8 lines to a.mjs')
    expect(serverError('no provider available; set an API key')).toBe('no provider available; set an API key')
    expect(localizeSkipped('Skipped: "a" failed, so this task did not run. Fix or re-run it first.')).toBe('"a" failed, so this task did not run. Fix or re-run it first.')
  })

  it('matches the footer core writes (singular and plural)', () => {
    expect(footer).toMatch(FOOTER_RE)
    expect('[explore agent · interrupted · 1 tool call · 0.5k tokens · 0.2s · session abc]').toMatch(FOOTER_RE)
  })

  it('reads the report footer and notes in Chinese, keeping the model text', () => {
    zh()
    const out = localizeReport(`${report}\n\n(The sub-agent hit its step limit; this report may be incomplete.)`)
    expect(out).toContain('Fixed the rounding in src/cart.mjs.')
    expect(out).toContain('[构建代理 · 完成 · 2 次工具调用 · 3.3k 个 token')
    expect(out).toContain('会话 0f3a9c1e]')
    expect(out).not.toContain('tool calls')
    expect(out).not.toContain('step limit')
    expect(localizeReport('The sub-agent failed: the turn failed')).toBe(`${ZH_CN['The sub-agent failed: {error}']!.replace('{error}', ZH_CN['the turn failed']!)}`)
  })

  it('reads a planned brief in Chinese', () => {
    zh()
    const long = 'x'.repeat(6100)
    const brief = planBrief('Add a test', [{ id: 'fix', role: 'build', description: 'fix rounding', status: 'done', report: long } as never], ['test passes'])
    const out = localizeBrief(brief)
    expect(out.startsWith('Add a test')).toBe(true)
    expect(out).toContain('### fix（构建 · fix rounding）')
    expect(out).toContain('## 验收标准')
    expect(out).toContain('- test passes')
    expect(out).toContain('另起一行说明依据')
    expect(out).not.toMatch(/Results of the tasks|more characters|End your report/)
  })

  it('reads skipped tasks in Chinese', () => {
    zh()
    const out = localizeSkipped('Skipped: "a" failed, "b" was skipped, so this task did not run. Fix or re-run them first.')
    expect(out).toContain('“a”')
    expect(out).toContain('“b”')
    expect(out).not.toMatch(/Skipped|did not run/)
    expect(localizeSkipped('Skipped: something new')).toBe('something new')
  })

  it('reads core tool result lines in Chinese and keeps the rest', () => {
    zh()
    expect(localizeToolOutput('Wrote 8 lines to test/cart.test.mjs')).not.toContain('Wrote')
    expect(localizeToolOutput('Wrote 8 lines to test/cart.test.mjs')).toContain('test/cart.test.mjs')
    expect(localizeToolOutput('No matches found')).toBe(ZH_CN['No matches found'])
    expect(localizeToolOutput('src/a.ts:1: hello\nmore')).toBe('src/a.ts:1: hello\nmore')
    // a command's own output is not ours to translate; core's denial is
    expect(localizeToolOutput('No files found', 'Bash')).toBe('No files found')
    expect(localizeToolOutput('The user denied this tool call. Do not retry it unchanged.', 'Bash')).toBe(ZH_CN['You denied this tool call.'])
    expect(localizeToolOutput('The user denied this tool call and said: "use pnpm"')).toContain('use pnpm')
  })

  it('reads server errors in Chinese, inner ones too, unknown ones as is', () => {
    zh()
    for (const e of SERVER_ERRORS) expect(ZH_CN[e], e).toBeTruthy()
    expect(serverError('no provider available; set an API key')).toBe(ZH_CN['no provider available; set an API key'])
    expect(serverError('无法重命名：a turn is already running')).toBe(`无法重命名：${ZH_CN['a turn is already running']}`)
    expect(serverError('something brand new')).toBe('something brand new')
    expect(serverError('The model "MiniMax-M2" is no longer available. (2069)')).toBe(
      ZH_CN['The model "{model}" is no longer available. Open Connections, refresh MiniMax, and pick MiniMax-M3.1-Flash or MiniMax-M3.'].replace('{model}', 'MiniMax-M2'),
    )
    expect(serverError(undefined)).toBe('')
  })

  it('has zh for the token labels', () => {
    expect(ZH_CN['{tok} tok']).toBe('{tok} token')
    expect(ZH_CN['tok/s']).toBeTruthy()
  })
})
