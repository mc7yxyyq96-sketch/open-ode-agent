import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { searchFiles, splitGlobs } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-proj-'))
  const w = (f: string, t: string) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t))
  w('src/mail.ts', 'export function sendMail(to: string) {\n  return send(to)\n}\n// sendMailLater is different\n')
  w('src/util.ts', 'import { sendMail } from "./mail"\nconst SENDMAIL = 1\n')
  w('test/mail.test.ts', 'sendMail("a")\n')
  w('src/uni.ts', 'const s = "héllo wörld"; sendMail(s)\n')
  w('src/long.ts', 'x'.repeat(1000) + ' sendMail ' + 'y'.repeat(1000) + '\n')
  w('.env', 'SENDMAIL_TOKEN=secret-value\n')
  w('token.json', '{"t":1}')
  w('id_dsa', 'private')
  w('private/notes.md', 'sendMail from private\n')
  w('ignored/out.ts', 'sendMail ignored\n')
  w('.gitignore', 'ignored/\n')
  w('.ode/settings.json', JSON.stringify({ permissions: { deny: ['Read(private/**)'] } }))
  return dir
}

describe('BL-106d searchFiles', () => {
  it('finds literal matches grouped by file with line numbers and character ranges', async () => {
    const dir = project()
    const r = await searchFiles(dir, { query: 'sendMail' })
    expect(r.error).toBeUndefined()
    const paths = r.files.map((f) => f.path)
    expect(paths).toContain('src/mail.ts')
    expect(paths).not.toContain('ignored/out.ts')
    expect(paths).not.toContain('.env')
    const mail = r.files.find((f) => f.path === 'src/mail.ts')!
    expect(mail.lines.map((l) => l.line)).toEqual([1, 4])
    const l1 = mail.lines[0]!
    expect(l1.text.slice(l1.ranges[0]![0], l1.ranges[0]![1])).toBe('sendMail')
    // case-insensitive by default: SENDMAIL matches
    expect(r.files.find((f) => f.path === 'src/util.ts')!.count).toBe(2)
    expect(r.total).toBe(r.files.reduce((n, f) => n + f.count, 0))
  })

  it('counts secret and denied files without showing them', async () => {
    const dir = project()
    const r = await searchFiles(dir, { query: 'sendmail', rules: { deny: ['Read(private/**)'] } })
    expect(r.skipped).toEqual({ secret: 1, denied: 1 })
    expect(JSON.stringify(r)).not.toContain('secret-value')
    expect(r.files.map((f) => f.path)).not.toContain('private/notes.md')
  })

  it('also skips expanded secret names (token.json, id_dsa, …)', async () => {
    const dir = project()
    const a = await searchFiles(dir, { query: 'private' })
    const b = await searchFiles(dir, { query: '"t":1' })
    expect(a.skipped.secret).toBeGreaterThanOrEqual(1)
    expect(b.skipped.secret).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(a)).not.toContain('id_dsa')
    expect(JSON.stringify(b.files)).not.toContain('"t":1')
  })

  it('match case, whole word, regex, include/exclude globs', async () => {
    const dir = project()
    const cs = await searchFiles(dir, { query: 'SENDMAIL', caseSensitive: true })
    expect(cs.files.map((f) => f.path)).toEqual(['src/util.ts'])
    const ww = await searchFiles(dir, { query: 'sendMail', wholeWord: true, include: 'src/mail.ts' })
    expect(ww.files[0]!.lines.map((l) => l.line)).toEqual([1])
    const re = await searchFiles(dir, { query: 'send(Mail)?\\(', regex: true, include: 'src/mail.ts' })
    expect(re.files[0]!.lines.map((l) => l.line)).toEqual([1, 2])
    const ex = await searchFiles(dir, { query: 'sendMail', exclude: 'test/**, src/long.ts' })
    expect(ex.files.map((f) => f.path).some((p) => p.startsWith('test/') || p === 'src/long.ts')).toBe(false)
    const inc = await searchFiles(dir, { query: 'sendMail', include: 'test/**' })
    expect(inc.files.map((f) => f.path)).toEqual(['test/mail.test.ts'])
    // literal by default: regex characters are plain text
    expect((await searchFiles(dir, { query: 'send(' })).files.map((f) => f.path)).toEqual(['src/mail.ts'])
    expect(splitGlobs(' a/**, ,b ')).toEqual(['a/**', 'b'])
  })

  it('reports a bad regex, maps UTF-8 offsets to characters and cuts long lines around the match', async () => {
    const dir = project()
    const bad = await searchFiles(dir, { query: '(unclosed', regex: true })
    expect(bad.files).toEqual([])
    expect(bad.error).toBeTruthy()
    const uni = (await searchFiles(dir, { query: 'wörld', include: 'src/uni.ts' })).files[0]!.lines[0]!
    expect(uni.text.slice(uni.ranges[0]![0], uni.ranges[0]![1])).toBe('wörld')
    const long = (await searchFiles(dir, { query: 'sendMail', include: 'src/long.ts' })).files[0]!.lines[0]!
    expect(long.text.length).toBeLessThanOrEqual(240)
    expect(long.pre).toBeGreaterThan(900)
    expect(long.text.slice(long.ranges[0]![0], long.ranges[0]![1])).toBe('sendMail')
  })

  it('stops at maxMatches and keeps per-file lines capped', async () => {
    const dir = project()
    fs.writeFileSync(path.join(dir, 'many.txt'), Array.from({ length: 300 }, (_, i) => `hit ${i}`).join('\n'))
    const r = await searchFiles(dir, { query: 'hit', maxMatches: 50 })
    expect(r.truncated).toBe(true)
    expect(r.total).toBe(50)
    // lines kept per file are capped, the count keeps going (up to 5× the cap)
    const p = await searchFiles(dir, { query: 'hit' })
    expect(p.files[0]!.count).toBe(300)
    expect(p.files[0]!.lines).toHaveLength(100)
    expect((await searchFiles(dir, { query: 'hit', maxPerFile: 10 })).files[0]!.count).toBe(50)
    expect((await searchFiles(dir, { query: '' })).files).toEqual([])
  })
})

describe('BL-106d GET /api/search/files', () => {
  it('searches with flags, applies the workspace deny rules and needs the token', async () => {
    const dir = project()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'search-home-'))
    const s = await startServer({ home, env: {} })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.searchFiles(dir, 'sendMail')
    expect(r.cwd).toBe(dir)
    expect(r.skipped).toEqual({ secret: 1, denied: 1 })
    expect(r.files.map((f) => f.path)).not.toContain('private/notes.md')
    const cs = await c.searchFiles(dir, 'SENDMAIL', { caseSensitive: true, include: 'src/**' })
    expect(cs.files.map((f) => f.path)).toEqual(['src/util.ts'])
    const re = await c.searchFiles(dir, 'send\\w+\\(', { regex: true, wholeWord: false, exclude: 'test/**' })
    expect(re.files.some((f) => f.path.startsWith('test/'))).toBe(false)
    await expect(c.searchFiles('relative', 'x')).rejects.toMatchObject({ status: 400 })
    await expect(c.searchFiles(dir, 'x'.repeat(501))).rejects.toMatchObject({ status: 400 })
    const res = await fetch(`${s.url}/api/search/files?cwd=${encodeURIComponent(dir)}&q=x`)
    expect(res.status).toBe(401)
  })
})
