import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { peekFile, peekStat } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-proj-'))
  const w = (f: string, t: string | Buffer = 'x') => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t))
  w('src/a.ts', 'export const a = 1\r\nexport const b = 2\n')
  w('.env', 'TOKEN=nope\n')
  w('config/credentials.json', '{}')
  w('token.json', '{}')
  w('auth.json', '{}')
  w('service-account.json', '{}')
  w('keys/my-api-key.txt', 'k')
  w('id_dsa', 'private')
  w('cert.p12', 'x')
  w('.pgpass', 'x')
  w('kubeconfig', 'x')
  w('private/notes.md', 'hidden\n')
  w('img.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2]))
  w('big.txt', Array.from({ length: 2000 }, (_, i) => `line ${i + 1}`).join('\n'))
  w('.ode/settings.json', JSON.stringify({ permissions: { deny: ['Read(private/**)'] } }))
  return dir
}

describe('BL-106 code peek: peekFile', () => {
  it('reads a workspace file with line count, normalised line ends and the relative path', () => {
    const dir = project()
    const r = peekFile(dir, 'src/a.ts')
    expect(r).toMatchObject({ ok: true, rel: 'src/a.ts', text: 'export const a = 1\nexport const b = 2', lines: 2, truncated: false })
    // absolute paths inside the workspace work too
    expect(peekFile(dir, path.join(dir, 'src/a.ts'))).toMatchObject({ ok: true, rel: 'src/a.ts' })
  })

  it('refuses secrets, deny rules, paths outside the workspace, folders, binaries and missing files', () => {
    const dir = project()
    const rules = { deny: ['Read(private/**)'] }
    expect(peekFile(dir, '.env')).toMatchObject({ ok: false, code: 'secret' })
    expect(peekFile(dir, 'config/credentials.json')).toMatchObject({ ok: false, code: 'secret' })
    for (const f of ['token.json', 'auth.json', 'service-account.json', 'keys/my-api-key.txt', 'id_dsa', 'cert.p12', '.pgpass', 'kubeconfig'])
      expect(peekFile(dir, f), f).toMatchObject({ ok: false, code: 'secret' })
    expect(peekFile(dir, 'private/notes.md', { rules })).toMatchObject({ ok: false, code: 'denied' })
    expect(peekFile(dir, '../outside.txt')).toMatchObject({ ok: false, code: 'outside' })
    expect(peekFile(dir, '/etc/hostname')).toMatchObject({ ok: false, code: 'outside' })
    expect(peekFile(dir, 'src')).toMatchObject({ ok: false, code: 'not-a-file' })
    expect(peekFile(dir, 'img.png')).toMatchObject({ ok: false, code: 'binary' })
    expect(peekFile(dir, 'src/gone.ts')).toMatchObject({ ok: false, code: 'missing' })
  })

  it('does not follow symlinks out of the workspace or into denied/secret files', () => {
    const dir = project()
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-out-'))
    fs.writeFileSync(path.join(outside, 'x.txt'), 'outside')
    fs.symlinkSync(path.join(outside, 'x.txt'), path.join(dir, 'link.txt'))
    fs.symlinkSync(path.join(dir, '.env'), path.join(dir, 'env-link.txt'))
    fs.symlinkSync(path.join(dir, 'private/notes.md'), path.join(dir, 'notes-link.md'))
    expect(peekFile(dir, 'link.txt')).toMatchObject({ ok: false, code: 'outside' })
    expect(peekFile(dir, 'env-link.txt')).toMatchObject({ ok: false, code: 'secret' })
    expect(peekFile(dir, 'notes-link.md', { rules: { deny: ['Read(private/**)'] } })).toMatchObject({ ok: false, code: 'denied' })
  })

  it('cuts large files at a line end', () => {
    const dir = project()
    const r = peekFile(dir, 'big.txt', { maxBytes: 100 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.truncated).toBe(true)
    expect(r.text.endsWith('\n')).toBe(false)
    expect(r.text.split('\n').every((l) => /^line \d+$/.test(l))).toBe(true)
    expect(r.size).toBeGreaterThan(100)
  })
})

describe('BL-106 code peek: GET /api/file', () => {
  it('serves files and applies the workspace deny rules from .ode/settings.json', async () => {
    const dir = project()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    expect(await c.file(dir, 'src/a.ts')).toMatchObject({ ok: true, lines: 2 })
    expect(await c.file(dir, 'private/notes.md')).toMatchObject({ ok: false, code: 'denied' })
    expect(await c.file(dir, '.env')).toMatchObject({ ok: false, code: 'secret' })
    expect(JSON.stringify(await c.file(dir, '.env'))).not.toContain('TOKEN')
    await expect(c.file('relative', 'a.ts')).rejects.toMatchObject({ status: 400 })
    const res = await fetch(`${s.url}/api/file?cwd=${encodeURIComponent(dir)}&path=src/a.ts`)
    expect(res.status).toBe(401)
  })
})

describe('BL-106c code peek: stat for outside edits', () => {
  it('peekStat returns size + mtime with the same refusals and reads nothing', () => {
    const dir = project()
    const r = peekStat(dir, 'src/a.ts')
    expect(r).toMatchObject({ ok: true, rel: 'src/a.ts', size: fs.statSync(path.join(dir, 'src/a.ts')).size })
    expect(r).not.toHaveProperty('text')
    expect(peekStat(dir, '.env')).toMatchObject({ ok: false, code: 'secret' })
    expect(peekStat(dir, 'private/notes.md', { rules: { deny: ['Read(private/**)'] } })).toMatchObject({ ok: false, code: 'denied' })
    expect(peekStat(dir, '../x')).toMatchObject({ ok: false, code: 'outside' })
    expect(peekStat(dir, 'src')).toMatchObject({ ok: false, code: 'not-a-file' })
    expect(peekStat(dir, 'nope.ts')).toMatchObject({ ok: false, code: 'missing' })
  })

  it('GET /api/file/stat follows edits and deny rules', async () => {
    const dir = project()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'peek-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const a = await c.fileStat(dir, 'src/a.ts')
    expect(a.ok).toBe(true)
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 100000\n')
    fs.utimesSync(path.join(dir, 'src/a.ts'), new Date(), new Date(Date.now() + 5000))
    const b = await c.fileStat(dir, 'src/a.ts')
    expect(b.ok && a.ok && (b.mtimeMs !== a.mtimeMs || b.size !== a.size)).toBe(true)
    expect(await c.fileStat(dir, 'private/notes.md')).toMatchObject({ ok: false, code: 'denied' })
    fs.rmSync(path.join(dir, 'src/a.ts'))
    expect(await c.fileStat(dir, 'src/a.ts')).toMatchObject({ ok: false, code: 'missing' })
    await expect(c.fileStat('relative', 'a.ts')).rejects.toMatchObject({ status: 400 })
  })
})
