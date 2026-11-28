import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError, buildFileTree, flattenTree, foldContext, parseUnifiedDiff, reviewMessage, selectionRef, treeFiles, type DiffLine } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

describe('review helpers', () => {
  it('builds a folder-first tree, merging single-folder chains', () => {
    const files = ['src/lib/a.ts', 'src/lib/b.ts', 'README.md', 'src/main.ts', 'docs/x/y/z.md'].map((p) => ({ path: p }))
    const tree = buildFileTree(files)
    const rows = flattenTree(tree)
    expect(rows.map((r) => `${'  '.repeat(r.depth)}${r.node.name}`)).toEqual(['docs/x/y', '  z.md', 'src', '  lib', '    a.ts', '    b.ts', '  main.ts', 'README.md'])
    expect(flattenTree(tree, new Set(['src'])).map((r) => r.node.name)).toEqual(['docs/x/y', 'z.md', 'src', 'README.md'])
    expect(treeFiles(tree).map((f) => f.path)).toEqual(['docs/x/y/z.md', 'src/lib/a.ts', 'src/lib/b.ts', 'src/main.ts', 'README.md'])
  })
  it('folds long unchanged runs, keeps context, and expands by id', () => {
    const lines: DiffLine[] = [
      ...Array.from({ length: 20 }, (_, i): DiffLine => ({ n: String(i + 1), sign: ' ', text: `l${i + 1}` })),
      { n: '21', sign: '+', text: 'new' },
      ...Array.from({ length: 10 }, (_, i): DiffLine => ({ n: String(i + 22), sign: ' ', text: `m${i}` })),
    ]
    const rows = foldContext(lines)
    expect(rows.map((r) => (r.fold ? `fold:${r.fold.hidden}` : r.n))).toEqual(['fold:17', '18', '19', '20', '21', '22', '23', '24', 'fold:7'])
    expect(rows[0]!.fold!.id).toBe(0)
    expect(foldContext(lines, { expanded: new Set([0]) }).length).toBe(1 + 20 + 3 + 1)
    expect(rows[1]!.src).toBe(17)
    // short runs stay open
    expect(foldContext(lines.slice(14, 27)).some((r) => r.fold)).toBe(false)
  })
  it('turns selections into file:line refs and comments into one message', () => {
    const lines = parseUnifiedDiff('@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n')
    expect(selectionRef(lines.slice(1, 3))).toEqual({ side: 'new', start: 2, end: 2 })
    expect(selectionRef(lines.slice(1, 2))).toEqual({ side: 'old', start: 2, end: 2 })
    expect(selectionRef(lines)).toEqual({ side: 'new', start: 1, end: 3 })
    const msg = reviewMessage(
      [
        { id: '1', path: 'src/a.ts', ref: { side: 'new', start: 2, end: 3 }, quote: lines.slice(2), text: 'Name this better ' },
        { id: '2', path: 'b.md', ref: { side: 'old', start: 4, end: 4 }, quote: [{ n: '4', sign: '-', text: '```js' }], text: 'Why drop this?' },
      ],
      'turn',
    )
    expect(msg).toContain('from your last turn and left 2 comments')
    expect(msg).toContain('1. src/a.ts:2-3\n```diff\n+ B\n  c\n```\nName this better')
    expect(msg).toContain('2. b.md:4 (removed lines)\n````diff\n- ```js\n````\nWhy drop this?')
  })
})

describe('review over the API', () => {
  it('lists the turn, session and tree scopes and serves full-context diffs', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-api-')))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'review-api-home-'))
    fs.writeFileSync(path.join(dir, 'a.txt'), Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n')
    const mockScript = {
      turns: [
        [
          { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] },
          { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'line 20\n', new_string: 'line twenty\n' } }] },
          { text: 'done' },
        ],
      ],
    }
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: mockScript as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const empty = await c.review(id)
    expect(empty).toMatchObject({ scope: 'turn', files: [], turns: [] })
    await c.send(id, 'rename line 20')
    for (let i = 0; i < 200 && (await c.review(id)).files.length === 0; i++) await new Promise((r) => setTimeout(r, 25))
    for (let i = 0; i < 200 && (await c.getSession(id)).busy; i++) await new Promise((r) => setTimeout(r, 25))
    const t = await c.review(id, 'turn')
    expect(t).toMatchObject({ scope: 'turn', prompt: 'rename line 20', adds: 1, dels: 1, files: [{ path: 'a.txt', kind: 'modified' }] })
    expect((await c.review(id, 'session')).files).toHaveLength(1)
    expect(await c.review(id, 'tree')).toMatchObject({ notRepo: true })
    const d = await c.reviewDiff(id, 'turn', 'a.txt', t.index)
    const lines = parseUnifiedDiff(d.diff)
    expect(lines).toHaveLength(41)
    expect(foldContext(lines).filter((r) => r.fold).map((r) => r.fold!.hidden)).toEqual([16, 17])
    const err = (p: Promise<unknown>) => p.then(() => undefined, (e: ApiError) => e.status)
    expect(await err(c.reviewDiff(id, 'turn', 'nope.txt'))).toBe(404)
    expect(await err(c.review(id, 'bogus' as any))).toBe(400)
    expect(await err(c.review('missing'))).toBe(404)
  })
})
