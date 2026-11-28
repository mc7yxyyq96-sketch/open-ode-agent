import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadExperience, promoteExperience, recordSuccessfulRun } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-180: GET /api/experience/export and POST /api/experience/import

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot(home: string) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return { c: new AgentClient(s.url, s.token), s }
}
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: Error) => e.message)

describe('experience export / import over the API (BL-180)', () => {
  it('exports active lessons, imports them elsewhere as candidates, approves the ready ones on request', async () => {
    const home = tmp('exp-xa-home-')
    const proj = tmp('exp-xa-proj-')
    const p = { kind: 'rule' as const, title: 'Typecheck first', text: 'Run pnpm typecheck before pnpm test; type errors fail tests late.', scope: 'user' as const }
    for (const k of [1, 2]) recordSuccessfulRun(home, { sessionId: `s${k}`, cwd: proj, proposals: [p] })
    recordSuccessfulRun(home, { sessionId: 's3', cwd: proj, proposals: [{ kind: 'rule', title: 'Unproven', text: 'Only one run vouched for this one so far, it stays a candidate.', scope: 'project' }] })
    promoteExperience(home, loadExperience(home).items.find((i) => i.title === p.title)!.id)
    const { c } = await boot(home)
    const x = await c.exportExperience()
    expect(x.format).toBe('ode-agent-experience')
    expect(x.lessons.map((l) => l.title)).toEqual(['Typecheck first'])
    expect(JSON.stringify(x)).not.toMatch(/sessionId|evidence/)
    expect((await c.exportExperience({ statuses: ['active', 'candidate'] })).lessons).toHaveLength(2)
    expect(await fail((c as any).req('GET', '/api/experience/export?statuses=nope'))).toMatch(/statuses must be/)

    const other = tmp('exp-xa-other-')
    const { c: c2 } = await boot(other)
    const dry = await c2.importExperience({ text: JSON.stringify(x), dryRun: true })
    expect(dry).toMatchObject({ dryRun: true, found: 1, ready: 1 })
    expect((await c2.experience(proj)).items).toEqual([])
    const r = await c2.importExperience({ text: JSON.stringify(x), cwd: proj, approve: true })
    expect(r.added).toHaveLength(1)
    expect(r.added[0]).toMatchObject({ title: 'Typecheck first', imported: { runs: 2, status: 'active' } })
    expect(r.approved).toEqual([r.added[0]!.id])
    expect(r.added[0]!.status).toBe('active')
    const list = await c2.experience(proj)
    expect(list.items[0]).toMatchObject({ status: 'active', imported: { runs: 2 } })
    const again = await c2.importExperience({ text: JSON.stringify(x) })
    expect(again.added).toEqual([])
    expect(again.skipped[0]!.code).toBe('have')

    expect(await fail(c2.importExperience({ text: '{nope' }))).toMatch(/not valid JSON/)
    expect(await fail(c2.importExperience({ text: 'x'.repeat(2_000_001) }))).toMatch(/too big/)
    expect(await fail(c2.importExperience({ text: '[]', into: 'relative/dir' }))).toMatch(/into/)
    expect(await fail((c2 as any).req('POST', '/api/experience/import', { text: 5 }))).toMatch(/text/)
  })
})
