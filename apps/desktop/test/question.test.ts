import { describe, expect, it } from 'vitest'
import type { AskedQuestion } from '@ode/client'
import { answerSummary, buildReply, emptyDraft, isAnswered, pick, toggleOther } from '../src/renderer/src/lib/question'
import { attentionText, attentionTitle } from '../src/renderer/src/lib/attention'
import type { ToolItem } from '../src/renderer/src/lib/group'

const single: AskedQuestion = { question: 'Format?', header: 'Format', options: [{ label: 'CSV' }, { label: 'JSON' }] }
const multi: AskedQuestion = { question: 'Scope?', options: [{ label: 'Orders' }, { label: 'Refunds' }], multiSelect: true }
const open: AskedQuestion = { question: 'Name?' }

describe('question card drafts (BL-021)', () => {
  it('single choice behaves like a radio group', () => {
    let d = pick(single, emptyDraft(), 'CSV')
    expect(d.selected).toEqual(['CSV'])
    d = pick(single, d, 'JSON')
    expect(d.selected).toEqual(['JSON'])
    d = pick(single, d, 'JSON')
    expect(d.selected).toEqual([])
  })

  it('multi select toggles each option independently', () => {
    let d = pick(multi, emptyDraft(), 'Orders')
    d = pick(multi, d, 'Refunds')
    expect(d.selected).toEqual(['Orders', 'Refunds'])
    d = pick(multi, d, 'Orders')
    expect(d.selected).toEqual(['Refunds'])
  })

  it('"Other" replaces the pick for single choice but adds a note for multi', () => {
    const s = toggleOther(single, pick(single, emptyDraft(), 'CSV'))
    expect(s).toMatchObject({ other: true, selected: [] })
    expect(pick(single, s, 'CSV')).toMatchObject({ other: false, selected: ['CSV'] })
    const m = toggleOther(multi, pick(multi, emptyDraft(), 'Orders'))
    expect(m).toMatchObject({ other: true, selected: ['Orders'] })
  })

  it('isAnswered needs a pick or non-blank text', () => {
    expect(isAnswered(single, emptyDraft())).toBe(false)
    expect(isAnswered(single, { selected: [], other: true, text: '  ' })).toBe(false)
    expect(isAnswered(single, { selected: [], other: true, text: 'Parquet' })).toBe(true)
    // text without "Other" is ignored when the question has options
    expect(isAnswered(single, { selected: [], other: false, text: 'x' })).toBe(false)
    expect(isAnswered(open, { selected: [], other: false, text: 'Ada' })).toBe(true)
  })

  it('buildReply is undefined until every question is answered', () => {
    const qs = [single, multi, open]
    const drafts = [pick(single, emptyDraft(), 'CSV'), emptyDraft(), { ...emptyDraft(), text: ' Ada ' }]
    expect(buildReply(qs, drafts)).toBeUndefined()
    drafts[1] = { ...pick(multi, emptyDraft(), 'Refunds'), other: true, text: 'last 30 days' }
    expect(buildReply(qs, drafts)).toEqual({
      answers: [{ selected: ['CSV'] }, { selected: ['Refunds'], text: 'last 30 days' }, { selected: [], text: 'Ada' }],
    })
  })

  it('answerSummary lists picks and quotes free text', () => {
    const r = { answers: [{ selected: ['Orders', 'Refunds'], text: 'note' }] }
    expect(answerSummary(r, 0)).toEqual(['Orders', 'Refunds', '“note”'])
    expect(answerSummary(r, 3)).toEqual([])
    expect(answerSummary({ skipped: true }, 0)).toEqual([])
    expect(answerSummary(undefined, 0)).toEqual([])
  })
})

describe('attention (title badge + notification text)', () => {
  const tool = (p: Partial<ToolItem>): ToolItem => ({ kind: 'tool', id: 't', name: 'Bash', input: {}, status: 'awaiting', ...p }) as ToolItem

  it('prefixes the title only while waiting', () => {
    expect(attentionTitle('Agent', true)).toBe('● Agent')
    expect(attentionTitle('Agent', false)).toBe('Agent')
  })

  it('describes questions and approvals', () => {
    expect(attentionText(tool({ name: 'AskUserQuestion', question: { questions: [single] } }))).toEqual({ title: 'The agent has a question', body: 'Format?' })
    expect(attentionText(tool({ name: 'AskUserQuestion', question: { questions: [single, multi] } })).title).toBe('2 questions from the agent')
    expect(attentionText(tool({ input: { command: 'npm test' } }))).toEqual({ title: 'Approval needed', body: 'Run: npm test' })
    expect(attentionText(tool({ name: 'Edit', input: { file_path: 'src/a.ts' } })).body).toBe('Edit src/a.ts')
  })
})
