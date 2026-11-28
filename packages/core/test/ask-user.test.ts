import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  askUserTool,
  buildSystemPrompt,
  builtinTools,
  createSession,
  formatReply,
  ScriptedMockModel,
  validateReply,
  type AgentEvent,
  type MockStep,
  type QuestionReply,
} from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ask-'))
})

const questions = [
  { header: 'Format', question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON', description: 'nested' }] },
  { question: 'Which data?', multiSelect: true, options: [{ label: 'Orders' }, { label: 'Refunds' }, { label: 'Emails' }] },
]
const script: MockStep[] = [
  { text: 'Two questions first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] },
  { text: 'Thanks, done.' },
]

async function run(s: ReturnType<typeof createSession>, reply: (e: Extract<AgentEvent, { type: 'question.request' }>) => QuestionReply | 'abort', ac?: AbortController) {
  const events: AgentEvent[] = []
  for await (const e of s.send('export it', { signal: ac?.signal })) {
    events.push(e)
    if (e.type === 'question.request') {
      expect(s.pendingQuestions()).toEqual([{ requestId: e.requestId, toolCallId: e.toolCallId, questions: e.questions }])
      const r = reply(e)
      if (r === 'abort') ac!.abort()
      else s.answerQuestion(e.requestId, r)
    }
  }
  return events
}

describe('AskUserQuestion', () => {
  it('is a built-in read tool and the prompt mentions it', () => {
    expect(builtinTools().map((t) => t.name)).toContain('AskUserQuestion')
    expect(askUserTool.kind).toBe('read')
    const p = buildSystemPrompt({ cwd: dir, mode: 'default', tools: builtinTools(), skills: [] })
    expect(p.text).toContain('AskUserQuestion tool')
    const p2 = buildSystemPrompt({ cwd: dir, mode: 'default', tools: builtinTools().filter((t) => t.name !== 'AskUserQuestion'), skills: [] })
    expect(p2.text).not.toContain('AskUserQuestion tool')
  })

  it('pauses the turn until answered and hands the answers to the model', async () => {
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [] })
    const events = await run(s, () => ({ answers: [{ selected: ['CSV'] }, { selected: ['Orders', 'Refunds'], text: 'last 30 days only' }] }))
    const types = events.map((e) => e.type)
    // no permission prompt for asking; request → result → tool.result in order
    expect(types).not.toContain('permission.request')
    expect(types.indexOf('question.request')).toBeLessThan(types.indexOf('question.result'))
    expect(types.indexOf('question.result')).toBeLessThan(types.indexOf('tool.result'))
    const res = events.find((e) => e.type === 'tool.result') as any
    expect(res.isError).toBe(false)
    expect(res.output).toBe('The user answered:\n1. Which format?\n   → CSV\n2. Which data?\n   → Orders; Refunds; (note) last 30 days only')
    expect(JSON.stringify(model.calls[1].prompt)).toContain('last 30 days only')
    expect(s.pendingQuestions()).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('is allowed in plan mode and can be skipped', async () => {
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'plan' })
    const events = await run(s, () => ({ skipped: true }))
    const qr = events.find((e) => e.type === 'question.result') as any
    expect(qr.reply).toEqual({ skipped: true })
    const res = events.find((e) => e.type === 'tool.result') as any
    expect(res).toMatchObject({ isError: false })
    expect(res.output).toMatch(/^The user skipped/)
    expect(JSON.stringify(model.calls[1].prompt)).toContain('best judgement')
  })

  it('stopping the turn while a question is open does not hang', async () => {
    const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [] })
    const ac = new AbortController()
    const events = await run(s, () => 'abort', ac)
    expect(events.find((e) => e.type === 'question.result')).toMatchObject({ aborted: true })
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ isError: true, output: 'Interrupted by the user before answering.' })
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'aborted' })
    expect(s.pendingQuestions()).toEqual([])
  })

  it('rejects replies that do not fit, and keeps waiting', async () => {
    const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [] })
    const errors: string[] = []
    await run(s, (e) => {
      for (const bad of [{ answers: [{ selected: ['CSV'] }] }, { answers: [{ selected: ['CSV', 'JSON'] }, { selected: ['Orders'] }] }, { answers: [{ selected: ['XML'] }, { selected: ['Orders'] }] }])
        try {
          s.answerQuestion(e.requestId, bad as any)
        } catch (err: any) {
          errors.push(err.message)
        }
      expect(() => s.answerQuestion('nope', { skipped: true })).toThrow(/No pending question/)
      return { answers: [{ selected: [], text: 'Parquet' }, { selected: ['Emails'] }] }
    })
    expect(errors).toEqual(['Invalid answer: expected 2 answer(s)', 'Invalid answer: answer 1: pick one option', 'Invalid answer: answer 1: "XML" is not one of the options'])
  })

  it('invalid tool input goes back to the model as an error, and askUser:false removes the tool', async () => {
    const bad: MockStep[] = [{ toolCalls: [{ name: 'AskUserQuestion', input: { questions: [] } }] }, { text: 'ok' }]
    const s = createSession({ model: new ScriptedMockModel(bad), cwd: dir, skillDirs: [] })
    const events: AgentEvent[] = []
    for await (const e of s.send('x')) events.push(e)
    expect(events.map((e) => e.type)).not.toContain('question.request')
    expect((events.find((e) => e.type === 'tool.result') as any).output).toMatch(/^Invalid input for AskUserQuestion/)
    const off = createSession({ model: new ScriptedMockModel(bad), cwd: dir, skillDirs: [], askUser: false })
    expect(off.tools.get('AskUserQuestion')).toBeUndefined()
  })

  it('validateReply / formatReply', () => {
    expect(validateReply(questions, { answers: [{ selected: ['JSON', 'JSON'] }, { selected: [], text: '  all  ' }] })).toEqual({
      answers: [{ selected: ['JSON'] }, { selected: [], text: 'all' }],
    })
    expect(validateReply(questions, { answers: [{ selected: [] }, { selected: ['Orders'] }] })).toBe('answer 1 is empty')
    expect(validateReply(questions, null)).toBe('reply must be an object')
    expect(validateReply(questions, { skipped: true, message: ' later ' })).toEqual({ skipped: true, message: 'later' })
    expect(formatReply(questions, { skipped: true, message: 'ask me tomorrow' })).toBe('The user skipped the question(s) and said: "ask me tomorrow"')
  })
})
