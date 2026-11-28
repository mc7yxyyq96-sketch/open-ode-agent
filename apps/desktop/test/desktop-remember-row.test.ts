// BL-251: the agent's Remember calls in words on the desktop — the fact on its own line, what came of it (saved · this
// project / already saved / refused in red with why), and an open card with the fact instead of the text for the model.
// The outputs come from the real core tool (temp home), so a change to its wording breaks this test.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { createRememberTool } from '@ode/core'
import { parseRememberOutput, rememberErrorText, rememberNote, rememberOutcome, rememberRowTone, rememberRowWraps } from '../src/renderer/src/lib/remember-tool'
import { failHint, outcome, RememberCard, ToolRow } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bl251-desk-'))
const cwd = path.join(home, 'proj')
fs.mkdirSync(cwd, { recursive: true })
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))
const tool = createRememberTool({ home, cwd })
const run = async (memory: string, scope?: 'user' | 'project') => (await (tool as any).execute({ memory, ...(scope ? { scope } : {}) }, {})) as { output: string; isError?: boolean }
const FACT = 'Staging deploys from the release branch with pnpm deploy:staging, never from main'
const row = (status: string, output: string | undefined, memory = FACT, isError = false) => ({ id: 'r1', name: 'Remember', input: { memory, scope: 'project' }, status, output, isError }) as any

describe('BL-251 desktop: Remember rows in words', () => {
  it('parses what the core tool answers', async () => {
    const saved = await run(FACT, 'project')
    expect(parseRememberOutput(saved.output)).toMatchObject({ state: 'saved', scope: 'project', text: FACT })
    expect(parseRememberOutput(saved.output)!.id).toMatch(/^mem_/)
    const dup = await run(FACT, 'project')
    expect(parseRememberOutput(dup.output)).toMatchObject({ state: 'duplicate', text: FACT })
    const everywhere = await run('Answer in short bullet points')
    expect(parseRememberOutput(everywhere.output)).toMatchObject({ state: 'saved', scope: 'user' })
    expect(parseRememberOutput('something else')).toBeUndefined()
    expect(parseRememberOutput(undefined)).toBeUndefined()
  })

  it('explains refusals in words, in both languages', async () => {
    const secret = await run('The staging deploy token is Xk9fQ2mLp7Rt4vBw8Zs3')
    expect(secret.isError).toBe(true)
    setLangPref('en')
    expect(rememberErrorText(secret.output)).toMatch(/^Not saved because it .+\. Memories never keep secrets\.$/)
    const long = await run('x'.repeat(2000))
    expect(rememberErrorText(long.output)).toMatch(/^Too long: 2000 characters \(at most \d+\)\.$/)
    const empty = await run('   ')
    expect(rememberErrorText(empty.output)).toBe('It needs some text.')
    expect(rememberErrorText('Memory is full (500 items). Delete some in Settings → Memory first.')).toBe('Memory is full (500 items). Forget some in Settings → Memory first.')
    expect(rememberErrorText('boom')).toBeUndefined()
    setLangPref('zh-CN')
    expect(rememberErrorText(secret.output)).toMatch(/^没有保存，因为.+。记忆里从不保存机密。$/)
    expect(rememberErrorText(secret.output)).not.toMatch(/looks like/)
    expect(rememberErrorText(long.output)).toMatch(/^太长了：2000 个字符/)
    setLangPref('en')
  })

  it('shows the outcome, the hint and the tone on the row', async () => {
    setLangPref('en')
    const saved = row('done', `Remembered (mem_abc12345, this project): ${FACT}\nThe user can review or delete it in Settings → Memory.`)
    expect(outcome(saved)).toBe('saved · this project')
    expect(outcome(row('done', `Remembered (mem_abc12345, all projects): ${FACT}`))).toBe('saved · everywhere')
    expect(outcome(row('done', `Already remembered (mem_abc12345): ${FACT}`))).toBe('already saved')
    const html = renderToStaticMarkup(createElement(ToolRow, { t: saved }))
    expect(html).toContain('data-testid="remember-row"')
    expect(html).toContain('wrap2')
    expect(html).toContain('trow-arg plain')
    expect(html).toContain('saved · this project')
    expect(html).not.toContain('mem_abc12345')
    const bad = row('error', 'Not saved: it looks like a key or token. Memories never store secrets.', 'token is Xk9fQ2mLp7Rt4vBw8Zs3', true)
    expect(failHint(bad)).toBe('Not saved because it looks like a key or token. Memories never keep secrets.')
    const bh = renderToStaticMarkup(createElement(ToolRow, { t: bad }))
    expect(bh).toContain('tone-bad')
    expect(bh).toContain('Not saved because it looks like a key or token.')
    expect(rememberRowTone('error')).toBe('bad')
    expect(rememberRowTone('done')).toBe('')
    expect(rememberRowWraps('Remember')).toBe(true)
    expect(rememberRowWraps('Read')).toBe(false)
    // other rows keep their test id
    expect(renderToStaticMarkup(createElement(ToolRow, { t: { ...saved, name: 'Read', input: { file_path: '/a' } } }))).not.toContain('remember-row')
  })

  it('opens as a card with the fact, where it applies and what happens next', () => {
    setLangPref('en')
    const saved = parseRememberOutput(`Remembered (mem_abc12345, this project): ${FACT}\nThe user can review or delete it in Settings → Memory.`)!
    const c = renderToStaticMarkup(createElement(RememberCard, { v: saved, input: { memory: FACT, scope: 'project' } }))
    expect(c).toContain('data-testid="remember-card"')
    expect(c).toContain('This project')
    expect(c).toContain(FACT)
    expect(c).toContain('Saved for this project. The agent uses it from its next step.')
    expect(c).toContain('Settings → Memory')
    expect(c).not.toContain('The user can review')
    const dup = renderToStaticMarkup(createElement(RememberCard, { v: { state: 'duplicate', text: FACT }, input: { memory: FACT } }))
    expect(dup).toContain('remember-card duplicate')
    expect(dup).not.toContain('Everywhere')
    expect(dup).toContain('It was already saved; nothing new was added.')
    const failed = renderToStaticMarkup(createElement(RememberCard, { v: { state: 'failed', error: 'It needs some text.' }, input: { memory: 'x' } }))
    expect(failed).toContain('remember-card failed')
    expect(failed).not.toContain('Settings → Memory')
    setLangPref('zh-CN')
    expect(rememberOutcome(saved)).toBe('已保存 · 此项目')
    expect(rememberNote({ state: 'saved', scope: 'user' })).toBe('已为所有项目保存。智能体从下一步起就会用到。')
    expect(renderToStaticMarkup(createElement(RememberCard, { v: saved, input: {} }))).toContain('可以在 设置 → 记忆 里查看或忘掉它。')
    setLangPref('en')
  })
})
