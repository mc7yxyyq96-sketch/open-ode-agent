import type { ToolItem } from '@ode/client'
import { describe, expect, it } from 'vitest'
import { foldSources, readersOf } from '../src/renderer/src/lib/fold-sources'

const read = (file_path: unknown, id = 'r'): ToolItem => ({
  kind: 'tool', id, name: 'Read', input: { file_path }, status: 'done', output: 'private file contents',
})
const task: ToolItem = {
  kind: 'tool', id: 'outer', name: 'Task', input: { id: 'team-0123456789abcdef-analyst', subagent_type: 'analyst' }, status: 'done',
}

describe('foldSources', () => {
  it('counts each reader once and forgets earlier reads after an edit', () => {
    const tools = ['a','b','c'].map((id) => ({ ...task, id }))
    const stored = tools.map(({ id }) => ({ id, toolCallId: id, readPaths: ['quote.md', 'quote.md'] }))
    expect(readersOf(foldSources(tools, '/project', stored)[0]!)).toEqual(['c','b','a'])
    const edit = { ...read('quote.md'), name: 'Write' }
    expect(readersOf(foldSources([...tools, edit], '/project', stored)[0]!)).toEqual([])
    expect(readersOf(foldSources([tools[0]!, edit, tools[1]!], '/project', stored)[0]!)).toEqual(['b'])
  })

  it('keeps the latest real operation per file, without input text or output', () => {
    const edit = { ...read('src/main.ts', 'e'), name: 'Edit' }
    const write = { ...read('./notes//./报价 表.md', 'w'), name: 'Write' }
    expect(foldSources([read('src/main.ts'), edit, read('src/Main.ts'), write, read('/work/src/Main.ts', 'last')], '/work/')).toEqual([
      { path: 'src/Main.ts', action: 'read', toolId: 'last' },
      { path: 'notes/报价 表.md', action: 'edit', toolId: 'w' },
      { path: 'src/main.ts', action: 'edit', toolId: 'e' },
    ])
  })

  it('links a successful child read to its outer Task before the final report arrives', () => {
    const live: ToolItem = {
      ...task, status: 'running',
      agent: { id: 'child', role: 'analyst', description: 'read quotes', status: 'running', items: [
        read('/work/报价.md'), { ...read('later.txt'), status: 'running' }, { ...read('ignored.txt'), name: 'Edit' },
      ] },
    }
    const result = [{ path: '报价.md', action: 'read', toolId: 'outer', agentId: 'child' }]
    expect(foldSources([live], '/work')).toEqual(result)
    expect(foldSources([live], '/work', [{ id: 'other', toolCallId: 'outer', readPaths: ['other.md'] }])).toEqual(result)
    expect(foldSources([live], '/work', [{ id: 'child', toolCallId: 'outer', readPaths: ['报价.md', 'a.ts'] }])).toEqual([
      ...result, { ...result[0], path: 'a.ts' },
    ])
    expect(foldSources([{ ...live, name: 'Split' }], '/work')).toEqual([])
    expect(foldSources([{ ...live, input: { id: 'normal' } }], '/work')).toEqual([])
    expect(foldSources([{ ...live, input: { ...task.input, worktree: true } }], '/work')).toEqual([])
    expect(foldSources([{ ...live, agent: { ...live.agent!, role: 'build' } }], '/work')).toEqual([])
  })

  it('merges only matching child receipts after reload and rejects ambiguous, stale and unsafe entries', () => {
    const receipt = { id: 'child', role: 'analyst', toolCallId: 'outer', readPaths: ['b.ts', 'a.ts', 'b.ts', '.env', '/out/x'] }
    expect(foldSources([task], '/work', [receipt])).toEqual(['b.ts', 'a.ts'].map((path) => ({ path, action: 'read', toolId: 'outer', agentId: 'child' })))
    expect(foldSources([], '/work', [receipt])).toEqual([])
    expect(foldSources([task], '/work', [{ ...receipt, toolCallId: 'other' }])).toEqual([])
    expect(foldSources([task], '/work', [{ ...receipt, role: 'verifier' }])).toEqual([])
    expect(foldSources([task], '/work', [receipt, { ...receipt, id: 'duplicate' }])).toEqual([])
    const reopened = { ...task, agent: { id: 'child', role: 'analyst', description: '', items: [], status: 'failed' as const } }
    expect(foldSources([reopened], '/work', [receipt]).map((s) => s.path)).toEqual(['b.ts', 'a.ts'])
    expect(foldSources([reopened], '/work', [{ ...receipt, id: 'other' }])).toEqual([])
  })

  it('does not infer files from commands, unconfirmed operations, failures or assistant prose', () => {
    const call = read('a.ts')
    expect(foldSources([
      { kind: 'assistant', id: 'a', text: 'I read src/a.ts', streaming: false },
      { ...call, name: 'Bash' }, { ...call, name: 'Grep' }, { ...call, output: undefined },
      { ...call, status: 'running' }, { ...call, status: 'awaiting' }, { ...call, status: 'denied' },
      { ...call, status: 'error' }, { ...call, isError: true }, read(null), read({}), read(''),
    ], '/work')).toEqual([])
    expect(foldSources([call], '')).toEqual([])
  })

  it('hides secret-like files and rejects paths outside the workspace', () => {
    const unsafe = [
      '/work2/a', '/Work/a', '/work/../a', '../a', './a/../../b', 'dir\\..\\elsewhere', '/work', './', '/work/a/',
      '//remote/share/a', 'C:\\users\\me\\a', 'https://example.test/a', 'file:///work/a', 'a\0b', 'a\nb', 'a\u202eb',
      '.env', 'dir/.ENV.local', 'src/id_rsa.pub', 'dir/credentials.json', 'token.json', '.git/config', '.ssh/config',
      'service-account-prod.json', 'keys/file.pem', 'api-key.txt', 'sub/.npmrc', 'password=hello_world_this_is_private',
    ]
    expect(foldSources(unsafe.map((s) => read(s)), '/work')).toEqual([])
  })

  it('normalizes Windows drive and UNC paths without crossing roots or exposing device paths', () => {
    const files = ['c:\\Work\\src\\sample.ts', '.\\Src\\Sample.ts', 'c:other.ts', 'c:\\work2\\a', 'D:\\Work\\a', '\\x', '\\\\?\\c:\\Work\\b', 'dir\\..\\a', 'NUL', 'data.txt:stream', 'a\\.. \\b']
    expect(foldSources(files.map((s) => read(s)), 'C:\\WORK').map((s) => s.path)).toEqual(['Src/Sample.ts'])
    expect(foldSources([read('\\\\server\\other\\b'), read('\\\\server\\share\\a')], '\\\\Server\\Share')).toEqual([
      { path: 'a', action: 'read', toolId: 'r' },
    ])
  })
})
