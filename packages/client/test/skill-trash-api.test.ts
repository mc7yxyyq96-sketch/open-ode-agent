// BL-395j: DELETE /api/skills/library moves the skill to the trash; GET / restore / delete-for-good routes
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))

describe('BL-395j skills trash API', () => {
  it('remove → trashed id → listed → restore; other projects are not listed nor restorable; purge', async () => {
    const home = tmp('sta-home-')
    const cwd = tmp('sta-cwd-')
    const other = tmp('sta-other-')
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    await c.createSkill({ cwd, scope: 'user', name: 'weekly-report', description: 'Friday report', body: 'Read commits' })
    await c.createSkill({ cwd, scope: 'project', name: 'team-deploy', description: 'Ship', body: 'go' })
    const r = await c.removeSkill(cwd, 'user', 'weekly-report')
    expect(r.trashed).toMatchObject({ name: 'weekly-report' })
    const rp = await c.removeSkill(cwd, 'project', 'team-deploy')
    let tr = await c.skillTrash(cwd)
    expect(tr).toMatchObject({ max: 50, days: 30 })
    expect(tr.items.map((x) => [x.name, x.scope, x.reason])).toEqual(expect.arrayContaining([['weekly-report', 'user', 'removed'], ['team-deploy', 'project', 'removed']]))
    // no folder paths in the reply
    expect(JSON.stringify(tr)).not.toContain(cwd)
    expect(JSON.stringify(tr)).not.toContain(home)
    expect((await c.skillTrash(other)).items.map((x) => x.name)).toEqual(['weekly-report'])
    await expect(c.restoreSkill(other, rp.trashed!.id)).rejects.toThrow(/no longer in the trash/)
    await expect(c.skillTrash('relative')).rejects.toThrow(/absolute/)

    expect(await c.restoreSkill(cwd, r.trashed!.id)).toEqual({ name: 'weekly-report', scope: 'user' })
    expect((await c.skillLibrary(cwd)).skills.find((x) => x.name === 'weekly-report')).toMatchObject({ layer: 'user' })
    expect((await c.skills(cwd)).some((x) => x.name === 'weekly-report')).toBe(true)
    await c.createSkill({ cwd, scope: 'project', name: 'team-deploy', description: 'New', body: 'new' })
    await expect(c.restoreSkill(cwd, rp.trashed!.id)).rejects.toThrow(/there now/)
    await c.purgeTrashedSkill(cwd, rp.trashed!.id)
    tr = await c.skillTrash(cwd)
    expect(tr.items).toEqual([])
    expect(fs.readFileSync(path.join(cwd, '.ode/skills/team-deploy/SKILL.md'), 'utf8')).toMatch(/new/)
  })
})
