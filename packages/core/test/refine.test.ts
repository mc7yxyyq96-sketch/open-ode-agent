import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  activeRulesFor,
  defaultPolicy,
  deleteExperience,
  EgressBlockedError,
  EgressPolicyMatcher,
  EXPERIENCE_MIN_RUNS,
  experiencePrompt,
  experienceReady,
  loadExperience,
  parseRefineReply,
  promoteExperience,
  Redactor,
  REFINE_MAX_PROPOSALS,
  refineMessages,
  refineSettings,
  relevanceTokens,
  rollbackExperience,
  runRefine,
  ScriptedMockModel,
  validateProposal,
  type MockScript,
} from '../src'

// fake values only (built by concatenation so scanners don't flag the test file)
const FAKE_KEY = 'sk-' + 'test' + 'AbCdEfGhIjKlMnOpQrStUv0123'
const FAKE_HOST = 'build01.' + 'internal'
const FAKE_IP = '192.0.2.' + '44'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-refine-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-refine-proj-'))
})

const chat = [
  { role: 'user' as const, content: `deploy with key ${FAKE_KEY} to ${FAKE_HOST} (${FAKE_IP}); 运行单元测试` },
  { role: 'assistant' as const, content: 'Ran pnpm test -- --run; all green.' },
]
const reply = (proposals: unknown[]) => JSON.stringify({ proposals })
const mock = (refine: string, record?: LanguageModelV4CallOptions[]) => new ScriptedMockModel({ turns: [], refine, ...(record ? { record } : {}) } as MockScript)
const redactor = () => new Redactor({ secrets: () => [] })
const RULE = { kind: 'rule', title: 'Unit tests need --run', text: 'Run unit tests with pnpm test -- --run so the suite exits.', scope: 'project', why: 'watch mode hung' }

describe('/refine request', () => {
  it('masks the transcript before it leaves: no key, host or IP in the request body', async () => {
    const record: LanguageModelV4CallOptions[] = []
    await runRefine({ model: mock(reply([RULE]), record), home, sessionId: 's1', cwd: proj, messages: chat, redactor: redactor() })
    expect(record.length).toBe(1)
    const body = JSON.stringify(record[0]!.prompt)
    expect(body).toContain('You are reviewing a coding-agent session')
    for (const leak of [FAKE_KEY, FAKE_HOST, FAKE_IP]) expect(body).not.toContain(leak)
    expect(body).toMatch(/<SECRET_1>/)
    expect(body).toMatch(/<HOST_1>/)
  })

  it('masks every kind by default even outside enterprise mode', () => {
    const m = refineMessages({ messages: chat, cwd: proj }, new Redactor({ secrets: () => [] }))
    const s = JSON.stringify(m.messages)
    expect(s).not.toContain(FAKE_KEY)
    expect(s).not.toContain(FAKE_IP)
    expect(m.system.startsWith('You are reviewing a coding-agent session')).toBe(true)
  })

  it('refuses before sending anything when the model endpoint is not on the allowlist', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const egress = new EgressPolicyMatcher({ mode: 'allowlist', allow: ['llm.corp.example'], allowPrivateNetworks: false, allowModelHosts: false })
    await expect(runRefine({ model: mock(reply([RULE]), record), home, sessionId: 's1', cwd: proj, messages: chat, baseURL: 'https://203.0.113.7/v1', egress })).rejects.toBeInstanceOf(EgressBlockedError)
    expect(record.length).toBe(0)
    // an allowed endpoint goes through
    const ok = await runRefine({ model: mock(reply([RULE]), record), home, sessionId: 's1', cwd: proj, messages: chat, baseURL: 'https://llm.corp.example/v1', egress })
    expect(ok.recorded.length).toBe(1)
  })
})

describe('/refine suggestions', () => {
  it('parses at most three and rejects bad JSON', () => {
    const many = Array.from({ length: 5 }, (_, k) => ({ ...RULE, title: `Rule ${k}`, text: `Do thing ${k} first.` }))
    const p = parseRefineReply('```json\n' + reply(many) + '\n```')
    expect(p.proposals.length).toBe(REFINE_MAX_PROPOSALS)
    expect(p.dropped.filter((d) => d.reason === 'over-limit').length).toBe(2)
    expect(() => parseRefineReply('no json here')).toThrow(/JSON/)
    expect(parseRefineReply(reply([{ kind: 'nope', title: 'x', text: 'y' }])).dropped[0]!.reason).toBe('invalid')
  })

  it('drops suggestions that carry a masked value or a secret', async () => {
    const r = await runRefine({
      model: mock(reply([{ kind: 'rule', title: 'Deploy host', text: 'Deploy to <HOST_1> first.' }, { kind: 'rule', title: 'Key', text: `Use ${FAKE_KEY}` }, RULE])),
      home,
      sessionId: 's1',
      cwd: proj,
      messages: chat,
      redactor: redactor(),
    })
    expect(r.recorded.map((x) => x.item.title)).toEqual(['Unit tests need --run'])
    expect(r.dropped.map((d) => d.reason).sort()).toEqual(['masked', 'masked'])
    expect(JSON.stringify(loadExperience(home))).not.toContain(FAKE_KEY)
  })

  it('only queues candidates: never active, ready after two different chats, then the user approves; rollback undoes it', async () => {
    const run = (sid: string) => runRefine({ model: mock(reply([RULE])), home, sessionId: sid, cwd: proj, messages: chat })
    const a = await run('s1')
    const item = a.recorded[0]!.item
    expect(item.status).toBe('candidate')
    expect(item.origin).toBe('refine')
    expect(experienceReady(item)).toBe(false)
    expect(activeRulesFor(home, proj)).toEqual([])
    // the same chat again does not count twice
    await run('s1')
    expect(experienceReady(loadExperience(home).items[0]!)).toBe(false)
    expect(() => promoteExperience(home, item.id)).toThrow(/Not ready/)
    await run('s2')
    const now = loadExperience(home).items[0]!
    expect(new Set(now.evidence.map((e) => e.sessionId)).size).toBe(EXPERIENCE_MIN_RUNS)
    expect(experienceReady(now)).toBe(true)
    expect(now.status).toBe('candidate')
    promoteExperience(home, item.id)
    expect(activeRulesFor(home, proj).map((i) => i.id)).toEqual([item.id])
    const back = rollbackExperience(home, item.id)
    expect(back.undid).toBe('promoted')
    expect(back.item.status).toBe('candidate')
    expect(activeRulesFor(home, proj)).toEqual([])
  })

  it('does not bring back a deleted lesson', async () => {
    const a = await runRefine({ model: mock(reply([RULE])), home, sessionId: 's1', cwd: proj, messages: chat })
    deleteExperience(home, a.recorded[0]!.item.id)
    const b = await runRefine({ model: mock(reply([RULE])), home, sessionId: 's2', cwd: proj, messages: chat })
    expect(b.recorded).toEqual([])
    expect(b.dropped[0]!.reason).toBe('deleted')
  })

  it('the default mock reply makes one candidate', async () => {
    const r = await runRefine({ model: new ScriptedMockModel({ turns: [] }), home, sessionId: 's1', cwd: proj, messages: chat })
    expect(r.recorded.length).toBe(1)
  })
})

describe('role and tool-note lessons', () => {
  it('need a target and are injected by relevance', async () => {
    expect(() => validateProposal({ kind: 'role', title: 'Explorer', text: 'Read before you search.' })).toThrow(/target/)
    expect(() => validateProposal({ kind: 'tool-note', title: 'Bash', text: 'x', target: 'bad name!' })).toThrow(/target/)
    const role = { kind: 'role', title: 'Explore role reads tests first', text: 'Open the test folder before the source.', target: 'explore', scope: 'project' }
    const note = { kind: 'tool-note', title: '数据库迁移', text: '运行迁移前先备份数据库。', target: 'Bash', scope: 'project' }
    for (const sid of ['s1', 's2']) await runRefine({ model: mock(reply([role, note])), home, sessionId: sid, cwd: proj, messages: chat })
    for (const i of loadExperience(home).items) promoteExperience(home, i.id)
    const ranked = activeRulesFor(home, proj, { query: '请帮我做数据库迁移' })
    expect(ranked[0]!.kind).toBe('tool-note')
    expect(activeRulesFor(home, proj, { query: 'explore the tests' })[0]!.kind).toBe('role')
    const prompt = experiencePrompt(ranked, { tool: false })
    expect(prompt).toContain('Sub-agent role notes')
    expect(prompt).toContain('(explore)')
    expect(prompt).toContain('Tool notes')
    expect(prompt).toContain('(Bash)')
  })

  it('splits CJK text into bigrams', () => {
    expect([...relevanceTokens('运行单元测试 pnpm')]).toEqual(expect.arrayContaining(['运行', '单元', '测试', 'pnpm']))
  })
})

describe('refine settings', () => {
  it('auto hint is off by default, can be switched on, and a managed policy can lock it off', () => {
    expect(refineSettings(undefined)).toMatchObject({ enabled: true, autoSuggest: false })
    expect(refineSettings({ refine: { autoSuggest: true } }).autoSuggest).toBe(true)
    const locked = { ...defaultPolicy(true), refine: { autoSuggest: false }, locked: ['refine.autoSuggest'] }
    expect(refineSettings({ refine: { autoSuggest: true } }, locked)).toMatchObject({ autoSuggest: false, autoSuggestLocked: true })
  })
})
