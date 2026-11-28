// BL-240: a refused lesson suggestion (too long, a secret, over the per-turn limit, malformed, the old "no name" skill
// error) says why in words on the row and in the open card; core's lesson store errors read in Chinese in Settings.
// In step with the messages core really throws.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { createProposeExperienceTool, EXPERIENCE_STAGE_LIMIT, ExperienceError, promoteExperience, recordSuccessfulRun, retireExperience, validateProposal } from '@ode/core'
import { experienceErrorText, proposeErrorText, SECRET_REASONS } from '../src/renderer/src/lib/propose-tool'
import { serverError } from '../src/renderer/src/lib/core-text'
import { failHint, outcome, ProposeCard, ToolRow } from '../src/renderer/src/ui/Tool'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8')
const zh = (f: () => void) => {
  setLangPref('zh-CN')
  try {
    f()
  } finally {
    setLangPref('en')
  }
}
afterEach(() => setLangPref('en'))

const refusal = (p: Record<string, unknown>) => {
  try {
    validateProposal(p as any)
  } catch (e) {
    if (e instanceof ExperienceError) return e.message
    throw e
  }
  throw new Error('not refused')
}

// what core really says
const ERR = {
  empty: refusal({ kind: 'rule', title: '', text: 'x' }),
  title: refusal({ kind: 'rule', title: 't'.repeat(120), text: 'x' }),
  rule: refusal({ kind: 'rule', title: 'Long', text: 'x'.repeat(640) }),
  skill: refusal({ kind: 'skill', title: 'Long', text: 'x'.repeat(4100) }),
  secret: refusal({ kind: 'rule', title: 'Key', text: 'Use the key sk-' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3' }),
  kind: refusal({ kind: 'tip', title: 'a', text: 'b' }),
  legacy: 'A skill needs a name made of letters or digits.',
}

describe('BL-240: refused suggestions in words', () => {
  it('every refusal core gives has words, in English and Chinese, with no English left in Chinese', () => {
    expect(proposeErrorText(ERR.empty)).toBe('It needs a title and text.')
    expect(proposeErrorText(ERR.title)).toBe('The title is longer than 100 characters.')
    expect(proposeErrorText(ERR.rule)).toBe('Too long for a rule: 640 characters (at most 600).')
    expect(proposeErrorText(ERR.skill)).toBe('Too long for a skill: 4100 characters (at most 4000).')
    expect(proposeErrorText(ERR.secret)).toMatch(/^Not kept because it .+\. Lessons never keep secrets\.$/)
    expect(proposeErrorText(ERR.kind)).toBe('The suggestion was malformed.')
    expect(proposeErrorText(ERR.legacy)).toMatch(/newer versions name it for you/)
    expect(proposeErrorText('Something else entirely')).toBeUndefined()
    expect(proposeErrorText(undefined)).toBeUndefined()
    zh(() => {
      for (const m of Object.values(ERR)) {
        const w = proposeErrorText(m)!
        expect(w, m).toBeTruthy()
        expect(w, m).not.toMatch(/[A-Za-z]{4}/)
      }
      expect(proposeErrorText(ERR.rule)).toBe('作为规则太长：640 个字符（最多 600 个）。')
    })
  })

  it('the per-turn limit, as the real tool answers it', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bl240-'))
    try {
      const tool = createProposeExperienceTool({ stage: { proposals: [] }, home, cwd: home }) as any
      let last = ''
      for (let k = 0; k <= EXPERIENCE_STAGE_LIMIT; k++) last = (await tool.execute({ kind: 'rule', title: `Rule ${k}`, text: `Do thing number ${k} first.` }, {})).output
      expect(proposeErrorText(last)).toBe(`Only ${EXPERIENCE_STAGE_LIMIT} lessons can be suggested per turn; this one was left out.`)
      const r = (await tool.execute({ kind: 'rule', title: 'Long', text: 'x'.repeat(640) }, {})) as { output: string; isError: boolean }
      expect(r.isError).toBe(true)
      expect(proposeErrorText(r.output)).toMatch(/^Too long for a rule/)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('every secret reason core gives is translated', () => {
    for (const r of SECRET_REASONS) expect(ZH_CN[r], r).toBeTruthy()
  })
})

const row = (input: any, output: string) => ({ id: 'p1', name: 'ProposeExperience', input, status: 'error', output, isError: true }) as any
const LONG = { kind: 'rule', title: 'Long rule', text: 'x'.repeat(640), scope: 'project' }

describe('BL-240: desktop row', () => {
  it('the hint under the row says why', () => {
    expect(failHint(row(LONG, ERR.rule))).toBe('Too long for a rule: 640 characters (at most 600).')
    zh(() => expect(failHint(row(LONG, ERR.rule))).toBe('作为规则太长：640 个字符（最多 600 个）。'))
    expect(outcome(row(LONG, ERR.rule))).toBeUndefined()
    // anything core didn't write keeps its first line
    expect(failHint(row(LONG, 'boom\nmore'))).toBe('boom')
  })
  it('opens on a refused card with the start of the lesson and the reason', () => {
    const html = renderToStaticMarkup(createElement(ToolRow, { t: row(LONG, ERR.rule) }))
    expect(html).toContain('Too long for a rule')
    expect(html).not.toContain('can be at most')
    const card = renderToStaticMarkup(createElement(ProposeCard, { v: { state: 'failed', error: proposeErrorText(ERR.rule) }, input: LONG }))
    expect(card).toContain('propose-card failed')
    expect(card).toContain('Rule')
    expect(card).toContain('x'.repeat(399) + '…')
    expect(card).not.toContain('x'.repeat(401))
    expect(css).toContain('.propose-card.failed')
  })
})

describe('BL-240: lesson store errors in Settings', () => {
  it('read in Chinese; English stays as core wrote it', () => {
    const msgs = [
      'A skill named "deploy" already exists (/p/.ode/skills/deploy/SKILL.md); rename this one first.',
      'Not ready: needs 2 successful runs in different sessions (has 1).',
      'Only an active experience can be retired.',
      'The reason can be at most 300 characters.',
      '/p/.ode/skills/x/SKILL.md was changed by hand; edit that file instead.',
      '/p/.ode/skills/x/SKILL.md was changed by hand; it was left as is.',
      'Nothing to undo for this experience.',
      'No such experience.',
      'No deleted experience with that id.',
      'Experience is full (500).',
      ERR.rule,
      ERR.secret,
    ]
    for (const m of msgs) expect(serverError(m)).toBe(m)
    zh(() => {
      for (const m of msgs) {
        const w = serverError(m)
        expect(w, m).not.toBe(m)
        expect(w.replace(/\/p\/[^）\s]+|deploy/g, ''), m).not.toMatch(/[A-Za-z]{4}/)
      }
      expect(serverError(msgs[1]!)).toBe('还不能批准：需要 2 个顺利结束的对话（目前 1 个）。')
    })
  })
  it('the messages match what core throws', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bl240s-'))
    try {
      const [r] = recordSuccessfulRun(home, { sessionId: 's1', cwd: home, proposals: [{ kind: 'rule', title: 'Unit tests need --run', text: 'Run unit tests with pnpm test -- --run.' }] })
      const msg = (f: () => unknown) => {
        try {
          f()
        } catch (e: any) {
          return e.message as string
        }
        return ''
      }
      expect(experienceErrorText(msg(() => promoteExperience(home, r!.item.id)))).toMatch(/^Not ready: it needs \d chats that ended well \(it has 1\)\.$/)
      expect(experienceErrorText(msg(() => retireExperience(home, r!.item.id)))).toBe('Only a lesson in use can be retired.')
      expect(experienceErrorText(msg(() => promoteExperience(home, 'exp_nope')))).toBe('No such lesson.')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

