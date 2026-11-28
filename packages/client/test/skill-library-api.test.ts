import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { BUILTIN_SKILLS } from '@ode/core'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p))

describe('BL-382a skills library API', () => {
  it('lists layers, creates, imports with preview, exports, removes, and switches a built-in off', async () => {
    const home = tmp('sl-home-')
    const cwd = tmp('sl-cwd-')
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    let lib = await c.skillLibrary(cwd)
    expect(lib.skills.filter((x) => x.layer === 'builtin').map((x) => x.name).sort()).toEqual([...BUILTIN_SKILLS.map((b) => b.name)].sort())
    expect(BUILTIN_SKILLS.length).toBeGreaterThanOrEqual(15)
    expect(lib.skills.every((x) => !x.removable)).toBe(true)
    await expect(c.skillLibrary('relative')).rejects.toThrow(/absolute/)

    await c.createSkill({ cwd, scope: 'project', name: 'deploy-notes', description: 'How we deploy', body: '1. run it' })
    await c.createSkill({ cwd, scope: 'user', name: 'code-review', description: 'My own review', body: 'mine' })
    await expect(c.createSkill({ cwd, scope: 'user', name: 'code-review', description: 'x', body: 'x' })).rejects.toThrow(/already exists/)
    await expect(c.createSkill({ cwd, scope: 'nowhere' as never, name: 'x', description: 'x', body: 'x' })).rejects.toThrow(/scope/)
    lib = await c.skillLibrary(cwd)
    expect(lib.skills.find((x) => x.name === 'deploy-notes')).toMatchObject({ layer: 'project', removable: true })
    expect(lib.skills.filter((x) => x.name === 'code-review').map((x) => [x.layer, x.shadowedBy ?? null])).toEqual([['user', null], ['builtin', 'user']])
    // the chat's own skill list sees the same winner
    expect((await c.skills(cwd)).find((x) => x.name === 'code-review')?.root).toBe(path.join(home, '.ode', 'skills'))

    // import: preview does not write
    const src = tmp('sl-src-')
    fs.mkdirSync(path.join(src, 'pdf'))
    fs.writeFileSync(path.join(src, 'pdf', 'SKILL.md'), '---\nname: pdf-tools\ndescription: Work with PDFs\n---\nsteps')
    fs.writeFileSync(path.join(src, 'pdf', 'merge.py'), 'print(1)')
    const pv = await c.previewSkillImport({ cwd, src: path.join(src, 'pdf') })
    expect(pv).toMatchObject({ name: 'pdf-tools', files: 2, scripts: ['merge.py'], exists: [] })
    expect(fs.existsSync(path.join(home, '.ode', 'skills', 'pdf-tools'))).toBe(false)
    const imp = await c.importSkill({ cwd, src: path.join(src, 'pdf') })
    expect(imp.name).toBe('pdf-tools')
    await expect(c.importSkill({ cwd, src: path.join(src, 'pdf') })).rejects.toThrow(/already exists/)
    await expect(c.importSkill({ cwd, src: 'relative' })).rejects.toThrow(/absolute/)
    expect((await c.skills(cwd)).some((x) => x.name === 'pdf-tools')).toBe(true)

    // export
    const dest = tmp('sl-dest-')
    expect((await c.exportSkill({ cwd, name: 'pdf-tools', dest })).files).toBe(2)
    await expect(c.exportSkill({ cwd, name: 'pdf-tools', dest })).rejects.toThrow(/already exists/)

    // built-in switch
    await c.setBuiltinSkill('brainstorm', false)
    expect((await c.skills(cwd)).some((x) => x.name === 'brainstorm')).toBe(false)
    expect((await c.skillLibrary(cwd)).skills.find((x) => x.name === 'brainstorm')).toMatchObject({ enabled: false })
    await c.setBuiltinSkill('brainstorm', true)
    expect((await c.skills(cwd)).some((x) => x.name === 'brainstorm')).toBe(true)
    await expect(c.setBuiltinSkill('nope', false)).rejects.toThrow(/No built-in/)

    // remove
    await c.removeSkill(cwd, 'user', 'pdf-tools')
    await expect(c.removeSkill(cwd, 'user', 'pdf-tools')).rejects.toThrow(/No skill folder/)
    expect((await c.skills(cwd)).some((x) => x.name === 'pdf-tools')).toBe(false)
  })
})


describe('BL-386 skills library edit + from-chat API', () => {
  it('reads, edits (bumps version), drafts and saves from chat', async () => {
    const home = tmp('sl386-home-')
    const cwd = tmp('sl386-cwd-')
    const s = await startServer({ home, env: {}, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const created = await c.createSkill({ cwd, scope: 'user', name: 'from-api', description: 'API skill', body: 'step one' })
    expect(created.version).toBe(1)
    const lib = await c.skillLibrary(cwd)
    const row = lib.skills.find((x) => x.name === 'from-api')!
    expect(row).toMatchObject({ editable: true, removable: true, version: 1 })
    expect(row.updatedAt).toBeTruthy()

    const detail = await c.readSkill(cwd, 'user', 'from-api')
    expect(detail.body).toContain('step one')
    const edited = await c.editSkill({ cwd, scope: 'user', name: 'from-api', description: 'API skill v2', body: 'step one\nstep two' })
    expect(edited.version).toBe(2)
    expect((await c.readSkill(cwd, 'user', 'from-api')).description).toBe('API skill v2')

    const draft = await c.skillFromChat({ cwd, text: '# Triage inbox\n\n1. Sort\n2. Reply', save: false })
    expect(draft.draft.name).toBe('triage-inbox')
    expect(draft.saved).toBeUndefined()
    const saved = await c.skillFromChat({ cwd, scope: 'project', text: '# Triage inbox\n\n1. Sort', save: true })
    expect(saved.saved?.name).toBe('triage-inbox')
    expect(saved.saved?.version).toBe(1)
    expect((await c.skillLibrary(cwd)).skills.some((x) => x.name === 'triage-inbox' && x.layer === 'project')).toBe(true)
  })
})
