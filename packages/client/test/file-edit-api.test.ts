import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// FE-a: the editable file panel over the API — the server decides (folder, secrets, conflicts), every save is undoable
let dir: string
let home: string
const servers: RunningServer[] = []
const f = (n: string) => path.join(dir, n)
const read = (n: string) => fs.readFileSync(f(n), 'utf8')
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fe-a-api-')))
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fe-a-home-')))
  fs.mkdirSync(f('src'))
  fs.writeFileSync(f('src/a.ts'), 'export const a = 1\n')
  fs.writeFileSync(f('.env'), 'TOKEN=nope\n')
  fs.mkdirSync(f('.ode'))
  fs.writeFileSync(f('.ode/settings.json'), JSON.stringify({ permissions: { deny: ['Edit(src/locked.ts)'] } }))
  fs.writeFileSync(f('src/locked.ts'), 'x\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } as any } })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'default' })).meta.id
  return { c, id, s }
}

describe('FE-a file edit API', () => {
  it('open → save → restore point → one undo puts it back', async () => {
    const { c, id } = await boot()
    const o = await c.fileForEdit(id, 'src/a.ts')
    expect(o).toMatchObject({ ok: true, rel: 'src/a.ts', text: 'export const a = 1\n' })
    if (!o.ok) return
    const r = await c.saveFile(id, { path: 'src/a.ts', text: 'export const a = 2\n', baseHash: o.hash })
    expect(r).toMatchObject({ ok: true, unchanged: false })
    expect(read('src/a.ts')).toBe('export const a = 2\n')
    const pts = await c.restorePoints(id)
    expect(pts.points[0]).toMatchObject({ kind: 'edit', prompt: 'src/a.ts' })
    const u = await c.undoRewind(id, r.ok ? r.restorePoint : undefined)
    expect(u).toMatchObject({ kind: 'edit', restored: [f('src/a.ts')] })
    expect(read('src/a.ts')).toBe('export const a = 1\n')
  })

  it('conflict: nothing written, the version on disk comes back; overwrite only with its hash', async () => {
    const { c, id } = await boot()
    const o = await c.fileForEdit(id, 'src/a.ts')
    if (!o.ok) throw new Error('open')
    fs.writeFileSync(f('src/a.ts'), 'agent was here\n')
    const r = await c.saveFile(id, { path: 'src/a.ts', text: 'mine\n', baseHash: o.hash })
    expect(r).toMatchObject({ ok: false, code: 'conflict', current: { text: 'agent was here\n' } })
    expect(read('src/a.ts')).toBe('agent was here\n')
    if (r.ok || r.code !== 'conflict') return
    expect(await c.saveFile(id, { path: 'src/a.ts', text: 'mine\n', baseHash: o.hash, overwrite: r.current.hash })).toMatchObject({ ok: true })
    expect(read('src/a.ts')).toBe('mine\n')
  })

  it('refusals come from the server: secret, outside, Edit deny rule; extra or bad fields are 400', async () => {
    const { c, id, s } = await boot()
    expect(await c.fileForEdit(id, '.env')).toMatchObject({ ok: false, code: 'secret' })
    expect(await c.fileForEdit(id, '../../etc/passwd')).toMatchObject({ ok: false, code: 'outside' })
    expect(await c.fileForEdit(id, 'src/locked.ts')).toMatchObject({ ok: false, code: 'edit-denied' })
    const h = '0'.repeat(64)
    // a renderer that skips its own checks still can't write a secret
    expect(await c.saveFile(id, { path: '.env', text: 'TOKEN=x', baseHash: h })).toMatchObject({ ok: false, code: 'secret' })
    expect(read('.env')).toBe('TOKEN=nope\n')
    const post = (body: unknown) => fetch(`${s.url}/api/sessions/${id}/file/save`, { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await post({ path: 'src/a.ts', text: 'x', baseHash: h, cwd: '/' })).status).toBe(400)
    expect((await post({ path: 'src/a.ts', text: 'x', baseHash: 'nothex' })).status).toBe(400)
    expect((await fetch(`${s.url}/api/sessions/nope/file/edit?path=a`, { headers: { authorization: `Bearer ${s.token}` } })).status).toBe(404)
  })

})
