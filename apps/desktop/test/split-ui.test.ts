// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { SplitCard } from '../src/renderer/src/ui/Split'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import type { ToolItem } from '../src/renderer/src/lib/group'

const changes = [
  { path: 'search.ts', status: 'added' as const, additions: 12, deletions: 0 },
  { path: 'readme.md', status: 'modified' as const, additions: 2, deletions: 3 },
]
const task = {
  id: 's:1', description: '实现搜索', status: 'done' as const, branch: 'agent/split-one',
  files: 2, additions: 14, deletions: 3, tests: 'passed' as const, cleaned: true,
  report: 'Tests: passed', changes,
  diff: 'diff --git a/search.ts b/search.ts\n+export const search = () => {}',
}
const item = (extra = {}): ToolItem => ({ kind: 'tool', id: 's', name: 'Split', input: {}, status: 'running', ...extra })
const html = (tool: ToolItem) => renderToStaticMarkup(createElement(SplitCard, { item: tool }))
afterEach(() => setLangPref('en'))
describe('parallel run cards', () => {
  it('renders Chinese live status, file list, diff preview and honest test-report label', () => {
    setLangPref('zh-CN')
    const out = html(item({ parallel: [task, { ...task, id: 's:2', status: 'running', tests: 'not-reported', cleaned: undefined, changes: undefined, diff: undefined }] }))
    expect(out).toContain('并行任务')
    expect(out).toContain('检查后可合并或丢弃')
    expect(out).toContain('agent/split-one')
    expect(out).toContain('+14')
    expect(out).toContain('测试：通过（子任务报告）')
    expect(out).toContain('工作区已清理 · 分支已保留')
    expect(out).toContain('测试结果由子任务报告，尚未独立验证')
    expect(out).toContain('split-task running')
    expect(out).toContain('已更改的文件')
    expect(out).toContain('search.ts')
    expect(out).toContain('readme.md')
    expect(out).toContain('差异预览')
    expect(out).toContain('+export const search')
  })
  it('reopens final task cards from persisted tool output without live events', () => {
    expect(html(item({ output: JSON.stringify({ tasks: [task] }) }))).toContain('search.ts')
  })
  it('keeps recovery failures visible and does not execute report HTML', () => {
    const out = html(item({ parallel: [{ ...task, status: 'failed', cleaned: false, error: 'Recovery worktree retained', report: '<script>alert(1)</script>', diff: '<script>x</script>' }] }))
    expect(out).toContain('Worktree retained for recovery')
    expect(out).toContain('Recovery worktree retained')
    expect(out).not.toContain('<script>')
  })
  it('shows a rejected Split as stopped, with the denial reason, not queued forever', () => {
    const out = html(item({ status: 'denied', output: 'The user denied this tool call.', input: { tasks: [{ description: 'one' }, { description: 'two' }] } }))
    expect(out).toContain('The user denied this tool call.')
    expect(out).toContain('Stopped')
    expect(out).not.toContain('split-task queued')
  })
  it('has queued planner cards before the first child starts', () => {
    expect(html(item({ input: { tasks: [{ description: 'Plan one' }, { description: 'Plan two' }] } }))).toContain('Plan two')
  })
  it('shows and N more when the file list is capped below files count', () => {
    const out = html(item({ parallel: [{ ...task, files: 5, changes: changes }] }))
    expect(out).toContain('and 3 more')
  })
})

describe('parallel run merge actions', () => {
  it('never enables legacy merge controls without an independent verification service', () => {
    setLangPref('zh-CN')
    const fake = {
      mergeSplitBranch: async () => ({ branch: 'agent/split-one', into: 'main', sha: 'abc', subject: 'm', commits: 1, files: 1 }),
      discardSplitBranch: async () => ({ branch: 'agent/split-one', deleted: true as const }),
      mergeSplitOrdered: async () => ({ merged: [], remaining: [] }),
    } as any
    const out = html(item({
      status: 'done',
      parallel: [
        task,
        { ...task, id: 's:2', description: '补充文档', branch: 'agent/split-two', files: 1, additions: 5, deletions: 0,
          changes: [{ path: 'docs/cli.md', status: 'modified', additions: 5, deletions: 0 }] },
      ],
    }))
    // without client: no action buttons
    expect(out).not.toContain('data-testid="split-merge"')
    const withClient = renderToStaticMarkup(createElement(SplitCard, {
      item: item({
        status: 'done',
        parallel: [
          task,
          { ...task, id: 's:2', description: '补充文档', branch: 'agent/split-two', files: 1, additions: 5, deletions: 0,
            changes: [{ path: 'docs/cli.md', status: 'modified', additions: 5, deletions: 0 }] },
        ],
      }),
      client: fake,
      cwd: '/tmp/proj',
    }))
    expect(withClient).toContain('检查后可合并或丢弃')
    expect(withClient).toMatch(/<button[^>]*data-testid="split-merge"[^>]*disabled/)
    expect(withClient).toMatch(/<button[^>]*data-testid="split-merge-all"[^>]*disabled/)
    expect(withClient).toContain('data-testid="split-discard"')
    expect(withClient).toContain('按顺序全部合并')
    expect(withClient).toContain('合并')
    expect(withClient).toContain('丢弃')
  })
})

describe('parallel run re-run', () => {
  const fake = {
    mergeSplitBranch: async () => ({}),
    discardSplitBranch: async () => ({}),
    mergeSplitOrdered: async () => ({ merged: [], remaining: [] }),
    rerunSplitChild: async () => ({}),
  } as any
  const withInput = (extra = {}) => item({ status: 'done', input: { tasks: [{ description: '实现搜索', prompt: '实现 search()' }] }, parallel: [task], ...extra })
  const render = (tool: ToolItem, props = {}) => renderToStaticMarkup(createElement(SplitCard, { item: tool, client: fake, cwd: '/tmp/proj', ...props }))

  it('shows a Chinese Re-run button when the card knows the brief (from tool input)', () => {
    setLangPref('zh-CN')
    const out = render(withInput())
    expect(out).toContain('data-testid="split-rerun"')
    expect(out).toContain('重新运行')
    expect(out).toContain('在新的工作区里再运行一次这个任务')
  })
  it('offers Re-run (not Merge) on a failed child with a retained branch', () => {
    const out = render(withInput({ parallel: [{ ...task, status: 'failed', tests: 'failed' }] }))
    expect(out).toContain('data-testid="split-rerun"')
    expect(out).toContain('data-testid="split-discard"')
    expect(out).not.toContain('data-testid="split-merge"')
  })
  it('hides Re-run without a brief, without a client, or while the Split is still running', () => {
    expect(render(item({ status: 'done', parallel: [task] }))).not.toContain('split-rerun"')
    expect(renderToStaticMarkup(createElement(SplitCard, { item: withInput() }))).not.toContain('split-rerun"')
    expect(render(withInput({ status: 'running' }))).not.toContain('split-rerun"')
  })
  it('shows the re-run result on the same card: new branch + old branch kept note', () => {
    setLangPref('zh-CN')
    const out = render(withInput(), {
      initialReruns: { 's:1': { previous: 'agent/split-one', task: { ...task, branch: 'agent/split-rerun-abc123def456', report: 'Tests: passed' } } },
    })
    expect(out).toContain('agent/split-rerun-abc123def456')
    expect(out).toContain('data-testid="split-rerun-note"')
    expect(out).toContain('由 agent/split-one 重新运行')
    expect(out).toMatch(/<button[^>]*data-testid="split-merge"[^>]*disabled/)
  })
  it('has zh strings for the confirm and progress text', () => {
    expect(ZH_CN['Re-run this task in a fresh worktree? The old branch stays until you Discard it.']).toContain('旧分支会保留，直到你点「丢弃」')
    expect(ZH_CN['Re-running in a fresh worktree from HEAD…']).toContain('正在从当前 HEAD 新建工作区重新运行')
    expect(ZH_CN['Re-running…']).toBe('正在重新运行…')
  })
})
