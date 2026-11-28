// BL-220: a second answer to an approval / question that was just answered gets 409 already_answered (not 404),
// and never reaches the next approval in the turn
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RecentAnswers, startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError, APPROVAL_ARM_MS, approvalArmLeft, approvalClock, approvalPressAllowed, isAlreadyAnswered } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbl-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dbl-home-'))
  fs.mkdirSync(path.join(dir, 'build'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

async function boot(turns: unknown[]) {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns } as any }, heartbeatMs: 50 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
  return { c, id }
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e) => e as ApiError)

describe('answering twice', () => {
  it('the repeat of an approval is 409 already_answered with the first decision; the next approval still waits', async () => {
    const { c, id } = await boot([
      [{ toolCalls: [{ name: 'Bash', input: { command: 'mkdir -p logs' } }] }, { toolCalls: [{ name: 'Bash', input: { command: 'rm -rf build' } }] }, { text: 'done' }],
    ])
    const seen: string[] = []
    let repeat!: Promise<ApiError | undefined>
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e) => {
        if (e.type === 'permission.request') {
          const rid = (e as any).requestId as string
          seen.push(rid)
          // the double press: the same request again, right after the first answer went through
          if (seen.length === 1) repeat = c.answer(id, rid, { decision: 'approve' }).then(() => fail(c.answer(id, rid, { decision: 'approve' })))
          else void repeat.then(() => c.answer(id, rid, { decision: 'deny' }))
        }
        if (e.type === 'done') sub.close(), resolve()
      })
    })
    await c.send(id, 'go')
    await done
    expect(seen.length).toBe(2)
    expect(seen[0]).not.toBe(seen[1])
    const e = (await repeat)!
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(409)
    expect(e.code).toBe('already_answered')
    expect(isAlreadyAnswered(e)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'build'))).toBe(true) // the second command was denied, not approved by the repeat
    expect(fs.existsSync(path.join(dir, 'logs'))).toBe(true)
    // a request id this chat never had is still 404
    const nope = await fail(c.answer(id, 'never-asked', { decision: 'approve' }))
    expect(nope?.status).toBe(404)
    expect(isAlreadyAnswered(nope)).toBe(false)
  })

  it('the repeat of a question answer is 409 already_answered too', async () => {
    const { c, id } = await boot([[{ toolCalls: [{ name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] } }] }, { text: 'ok' }]])
    let repeat!: Promise<ApiError | undefined>
    const done = new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e) => {
        if (e.type === 'question.request') {
          const rid = (e as any).requestId as string
          repeat = c.answerQuestion(id, rid, { skipped: true }).then(() => fail(c.answerQuestion(id, rid, { skipped: true })))
        }
        if (e.type === 'done') sub.close(), resolve()
      })
    })
    await c.send(id, 'go')
    await done
    const again = await repeat
    expect(again?.status).toBe(409)
    expect(again?.code).toBe('already_answered')
    expect(isAlreadyAnswered(new ApiError(404, 'no such pending question'))).toBe(false)
  })
})

describe('RecentAnswers', () => {
  it('keeps the decision, tells approvals and questions apart, and forgets the oldest past 200', () => {
    const r = new RecentAnswers(() => Date.UTC(2026, 10, 1, 18))
    r.note({ type: 'permission.result', requestId: 'p1', decision: 'deny' })
    r.note({ type: 'question.result', requestId: 'q1', reply: { skipped: true } })
    r.note({ type: 'text.delta', requestId: 'x' } as any)
    expect(r.get('p1', 'approval')).toEqual({ error: 'this approval was already answered', code: 'already_answered', kind: 'approval', decision: 'deny', at: '2026-11-01T18:00:00.000Z' })
    expect(r.get('p1', 'question')).toBeUndefined()
    expect(r.get('q1', 'question')).toMatchObject({ kind: 'question', skipped: true })
    expect(r.get('x', 'approval')).toBeUndefined()
    for (let i = 0; i < 250; i++) r.note({ type: 'permission.result', requestId: 'n' + i, decision: 'approve' })
    expect(r.size).toBe(200)
    expect(r.get('p1', 'approval')).toBeUndefined()
    expect(r.get('n249', 'approval')).toBeDefined()
  })
})

describe('approval press guard', () => {
  it('ignores presses for a moment after the card shows or after the last answer', () => {
    expect(APPROVAL_ARM_MS).toBe(600)
    expect(approvalPressAllowed(1000, 1000)).toBe(false)
    expect(approvalPressAllowed(1599, 1000)).toBe(false)
    expect(approvalPressAllowed(1600, 1000)).toBe(true)
    // the card was up for a while, but another one was answered 250 ms ago (the double press)
    expect(approvalPressAllowed(10_000, 1000, 9_750)).toBe(false)
    expect(approvalArmLeft(10_000, 1000, 9_750)).toBe(350)
    expect(approvalArmLeft(10_000, 1000, 2000)).toBe(0)
    expect(approvalPressAllowed(1100, 1000, 0, 0)).toBe(true)
    approvalClock.reset()
    expect(approvalClock.lastAnsweredAt()).toBe(0)
    approvalClock.answered(42)
    expect(approvalClock.lastAnsweredAt()).toBe(42)
    approvalClock.reset()
  })
})
