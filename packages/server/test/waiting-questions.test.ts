// INV-7e: GET /api/waiting lists questions (AskUserQuestion) with the approvals, masked, oldest first
import fs from 'node:fs'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { approvalsRoutes } from '../src/approvals-routes'

const FAKE = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
const homes: string[] = []
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true })
})
function setup() {
  let clock = 1_000_000
  const at = new Map<string, number>([['p1', clock - 5000], ['q1', clock - 9000]])
  const l: any = { id: 's1', cwd: '/work/shop', buffer: [{ type: 'permission.request', requestId: 'p1', name: 'Bash', input: { command: 'echo hi' }, reason: 'x' }] }
  l.session = {
    pendingRequests: () => ['p1'],
    pendingQuestions: () => [{ requestId: 'q1', toolCallId: 'c1', questions: [{ header: '发布', question: `今晚几点发版？口令 ${FAKE}`, options: [{ label: '20:00', description: `照旧 ${FAKE}` }, { label: '21:00' }] }] }],
  }
  l.answered = { askedAt: (r: string) => at.get(r), get: (r: string, kind: string) => (r === 'q0' && kind === 'question' ? { error: 'x', code: 'already_answered', kind: 'question', skipped: true, at: 'then' } : undefined) }
  const live = new Map<string, any>([['s1', l]])
  const store: any = { get: () => ({ meta: { title: '发版' } }) }
  const app = new Hono()
  approvalsRoutes(app as any, { live, store, clock: () => clock })
  return { app, live, store, pass: (ms: number) => (clock += ms), now: () => clock }
}

describe('INV-7e /api/waiting', () => {
  it('approvals and questions with kind, oldest first, masked; closed questions', async () => {
    const s = setup()
    const j = (await (await s.app.request('/api/waiting?known=q0,gone1')).json()) as any
    expect(j.items.map((x: any) => [x.kind, x.requestId])).toEqual([['question', 'q1'], ['approval', 'p1']])
    expect(j.items[0]).toMatchObject({ sessionId: 's1', title: '发版', place: 'shop', questions: [{ header: '发布', options: [{ label: '20:00' }, { label: '21:00' }] }] })
    expect(JSON.stringify(j)).not.toContain(FAKE)
    expect(j.closed).toEqual([{ requestId: 'q0', kind: 'question', state: 'answered', skipped: true, at: 'then' }, { requestId: 'gone1', state: 'gone' }])
    expect(j.reasonMax).toBeGreaterThan(0)
  })
})
