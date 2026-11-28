// INV-7f: the whole diff for the phone's viewer — parsed by file, masked as one diff per file BEFORE it is paged (a key
// on a page boundary, or a key block across one, never shows), whole rows per page, counts only past the caps
import { Hono } from 'hono'
import { simpleDiff } from '@ode/core'
import { describe, expect, it } from 'vitest'
import { CARD_DIFF_ROWS, DIFF_MAX_CHARS, DIFF_MAX_ROWS, DIFF_PAGE_ROWS, fullDiffPage, fullDiffSummary, parseFullDiff } from '../src/approval-diff'
import { approvalsRoutes } from '../src/approvals-routes'

const FAKE = ['ghp', 'Fak3T0kenFak3T0kenFak3T0kenFak3T0ken12'].join('_')
const PEM = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAzFAKEFAKEFAKEFAKEFAKEFAKEline1', 'qwertyFAKEKEYBODYline2qwertyFAKEKEYBODYline2', '-----END RSA PRIVATE KEY-----']
const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('\n') + '\n'
/** a Write preview over a 1500-line file with every 8th line changed (core's own simpleDiff) */
const big = () => {
  const old = lines(1500, (i) => `export const v${i} = ${i}`)
  const next = lines(1500, (i) => (i % 8 === 3 ? `export const v${i} = ${i} * 2` : `export const v${i} = ${i}`))
  return `src/big.ts\n${simpleDiff(old, next)}`
}
const all = (d: NonNullable<ReturnType<typeof parseFullDiff>>) => {
  const pages = []
  for (let off: number | undefined = 0; off !== undefined; ) {
    const p = fullDiffPage('r', d, off)
    pages.push(p)
    off = p.next
  }
  return pages
}

describe('INV-7f full diff', () => {
  it('a 1000+ row diff: rows with line numbers, counts, every change, whole-row pages', () => {
    const d = parseFullDiff(big())!
    expect(d.files).toEqual([{ name: 'src/big.ts', add: 188, del: 188, rows: d.rows.length, start: 0 }])
    expect(d.rows.length).toBeGreaterThan(1000)
    expect(d.changes).toHaveLength(188)
    expect(d.rows[d.changes[0]!]).toEqual({ f: 0, k: 'del', n: 4, t: 'export const v3 = 3' })
    expect(d.rows[d.changes[0]! + 1]).toEqual({ f: 0, k: 'add', n: 4, t: 'export const v3 = 3 * 2' })
    expect(d.rows.some((r) => r.k === 'gap')).toBe(true)
    const pages = all(d)
    expect(pages[0]!.rows).toHaveLength(DIFF_PAGE_ROWS)
    expect(pages.flatMap((p) => p.rows)).toEqual(d.rows)
    expect(pages.at(-1)!.next).toBeUndefined()
    expect(fullDiffSummary(d, false)).toEqual({ files: 1, rows: d.rows.length, add: 188, del: 188 })
    expect(fullDiffSummary(parseFullDiff('a.ts\n   1 - x\n   1 + y'), false)).toBeUndefined() // the card shows it all
    expect(CARD_DIFF_ROWS).toBe(80)
  })
  it('files of a multi-file preview (RenameSymbol / MoveFile blocks), Edit’s plain fallback', () => {
    const d = parseFullDiff('src/a.ts (2 edits)\n   3 - foo()\n   3 + bar()\n… 7 more diff lines\n\nsrc/old.ts (deleted)\n\nsrc/b.ts (1 edit)\n  10 - foo\n  10 + bar')!
    expect(d.files.map((f) => [f.name, f.add, f.del, f.rows, f.start])).toEqual([['src/a.ts (2 edits)', 1, 1, 3, 0], ['src/old.ts (deleted)', 0, 0, 0, 3], ['src/b.ts (1 edit)', 1, 1, 2, 3]])
    expect(d.rows[2]).toEqual({ f: 0, k: 'gap', t: '7', more: true })
    expect(d.changes).toEqual([0, 3])
    const p = parseFullDiff('notes.md\n- old one\nold two\n+ new one\nnew two')!
    expect(p.rows.map((r) => [r.k, r.t])).toEqual([['del', 'old one'], ['del', 'old two'], ['add', 'new one'], ['add', 'new two']])
    expect(parseFullDiff('$ echo hi')).toBeUndefined()
    expect(parseFullDiff('a.ts\n   1   same')).toBeUndefined()
  })
  it('a key exactly on a page boundary, and a key block across one, never shows in any page', () => {
    const rows: string[] = []
    for (let i = 0; i < 900; i++) rows.push(`${String(i + 1).padStart(4)} + line ${i}`)
    // rows 399 / 400: the last of page 1, the first of page 2
    rows[DIFF_PAGE_ROWS - 1] = `${String(DIFF_PAGE_ROWS).padStart(4)} + const token = '${FAKE}'`
    rows[DIFF_PAGE_ROWS] = `${String(DIFF_PAGE_ROWS + 1).padStart(4)} + GITHUB_TOKEN=${FAKE}`
    // a private key block from row 798 to row 801 (pages 2 and 3)
    PEM.forEach((l, k) => (rows[2 * DIFF_PAGE_ROWS - 2 + k] = `${String(2 * DIFF_PAGE_ROWS - 1 + k).padStart(4)} + ${l}`))
    const d = parseFullDiff(`config/deploy.ts\n${rows.join('\n')}`)!
    const pages = all(d)
    expect(pages).toHaveLength(3)
    const out = JSON.stringify(pages)
    expect(out).not.toContain(FAKE)
    for (let k = 0; k + 10 <= FAKE.length; k++) expect(out).not.toContain(FAKE.slice(k, k + 10))
    for (const l of PEM.slice(1, 3)) expect(out).not.toContain(l)
    expect(pages[0]!.rows.at(-1)!.t).toContain('[REDACTED]')
    expect(pages[1]!.rows[0]!.t).toContain('[REDACTED]')
    expect(pages[1]!.rows.at(-1)!.t).toBe('[REDACTED]') // inside the key block, on page 2's last row
    expect(pages[2]!.rows[0]!.t).toBe('[REDACTED]') // …and page 3's first
    expect(pages[0]!.rows.at(-1)!.n).toBe(DIFF_PAGE_ROWS) // line numbers kept
  })
  it('past the caps: counts only (the phone says to look on the computer); long rows are cut', () => {
    const many = parseFullDiff(`huge.ts\n${lines(DIFF_MAX_ROWS + 1, (i) => `${String(i + 1).padStart(6)} + x`)}`)!
    expect(many.tooLong).toBe(true)
    expect(fullDiffPage('r', many, 0)).toMatchObject({ tooLong: true, rows: [], total: 0, limits: { rows: DIFF_MAX_ROWS, chars: DIFF_MAX_CHARS } })
    expect(fullDiffSummary(many, false)).toMatchObject({ tooLong: true, add: DIFF_MAX_ROWS + 1 })
    expect(parseFullDiff(`x.ts\n   1 + ${'y'.repeat(DIFF_MAX_CHARS)}`)!.tooLong).toBe(true)
    const long = parseFullDiff(`min.js\n   1 + ${'z'.repeat(5000)}`)!
    expect(long.rows[0]).toMatchObject({ cut: true })
    expect(long.rows[0]!.t.length).toBe(2000)
  })
  it('GET /api/waiting/:id/diff pages a waiting approval; 404 / 409 otherwise; the card gets fullDiff', async () => {
    const answered = new Set<string>()
    const l: any = { id: 's1', cwd: '/work/shop', buffer: [{ type: 'permission.request', requestId: 'w1', name: 'Write', input: { file_path: 'src/big.ts' }, reason: 'x', preview: big() }, { type: 'permission.request', requestId: 'b1', name: 'Bash', input: { command: 'echo hi' }, reason: 'x', preview: '$ echo hi' }] }
    l.session = { pendingRequests: () => ['w1', 'b1'].filter((r) => !answered.has(r)), pendingQuestions: () => [] }
    l.answered = { askedAt: () => 1, get: (r: string, k: string) => (answered.has(r) && k === 'approval' ? { error: 'x', code: 'already_answered', kind: 'approval', decision: 'approve' } : undefined) }
    const app = new Hono()
    approvalsRoutes(app as any, { live: new Map([['s1', l]]), store: { get: () => ({ meta: { title: 't' } }) } as any })
    const w = (await (await app.request('/api/waiting')).json()) as any
    expect(w.items.find((x: any) => x.requestId === 'w1').fullDiff).toMatchObject({ files: 1, add: 188, del: 188 })
    expect(w.items.find((x: any) => x.requestId === 'b1').fullDiff).toBeUndefined()
    const p1 = (await (await app.request('/api/waiting/w1/diff')).json()) as any
    expect(p1).toMatchObject({ requestId: 'w1', offset: 0, next: DIFF_PAGE_ROWS })
    const p2 = (await (await app.request(`/api/waiting/w1/diff?offset=${p1.next}`)).json()) as any
    expect(p2.offset).toBe(DIFF_PAGE_ROWS)
    expect(p2.rows[0]).toEqual(parseFullDiff(big())!.rows[DIFF_PAGE_ROWS])
    expect((await app.request('/api/waiting/b1/diff')).status).toBe(404)
    expect((await app.request('/api/waiting/nope/diff')).status).toBe(404)
    answered.add('w1')
    const late = await app.request('/api/waiting/w1/diff')
    expect(late.status).toBe(409)
    expect(await late.json()).toMatchObject({ code: 'already_answered' })
  })
})
