// BL-115c slice 2: the background helpers chip/popover (desktop)
import { afterEach, describe, expect, it } from 'vitest'
import { approvalLine, autoContinueLine, autoContinueNote, helperActivity, helperApprovals, helperElapsed, helperFacts, helperIds, helpersChip, helperState, helpersSub, reportPreview, sortHelpers } from '../src/renderer/src/lib/helpers'
import { setLangPref } from '../src/renderer/src/i18n'

const iso = (n: number) => new Date(n).toISOString()
const h = (id: string, o: Record<string, unknown> = {}) =>
  ({ id, agentId: `a-${id}`, toolCallId: `tc-${id}`, role: 'explore', description: `Job ${id}`, status: 'running', startedAt: iso(1000), steps: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, steers: 0, ...o }) as any
afterEach(() => setLangPref('en'))

describe('BL-115c helpers view logic', () => {
  it('state: approval waits beat running; stopped reads as interrupted', () => {
    expect(helperState(h('h-1'))).toBe('running')
    expect(helperState(h('h-1'), 1)).toBe('awaiting')
    expect(helperState(h('h-1', { activity: 'waiting for approval' }))).toBe('awaiting')
    expect(helperState(h('h-1', { status: 'stopped' }))).toBe('interrupted')
    expect(helperState(h('h-1', { status: 'failed' }), 2)).toBe('failed')
  })
  it('chip: waiting first, then running, then finished; hidden with none', () => {
    expect(helpersChip([])).toBeNull()
    const list = [h('h-1'), h('h-2'), h('h-3', { status: 'done' })]
    expect(helpersChip(list)).toMatchObject({ label: '2 helpers running', tone: 'live', running: 2, waiting: 0, title: '3 background helpers · 2 running · 1 finished' })
    expect(helpersChip(list, (x) => (x.id === 'h-2' ? 1 : 0))).toMatchObject({ label: '1 helper needs you', tone: 'wait', waiting: 1 })
    expect(helpersChip([h('h-1', { status: 'done' })])).toMatchObject({ label: '1 helper finished', tone: 'idle' })
    setLangPref('zh-CN')
    expect(helpersChip(list)!.label).toBe('2 个助手运行中')
    expect(helpersChip(list, () => 1)!.label).toBe('2 个助手需要你处理')
  })
  it('sorts waiting → running (by id) → ended (latest first)', () => {
    const s = sortHelpers(
      [h('h-1', { status: 'done', endedAt: iso(5000) }), h('h-10'), h('h-2'), h('h-4', { status: 'stopped', endedAt: iso(9000) }), h('h-5')],
      (x) => (x.id === 'h-5' ? 1 : 0),
    )
    expect(s.map((x) => x.id)).toEqual(['h-5', 'h-2', 'h-10', 'h-4', 'h-1'])
  })
  it('activity, facts and elapsed read in both languages', () => {
    expect(helperActivity(undefined)).toBeUndefined()
    expect(helperActivity('thinking')).toBe('Thinking…')
    expect(helperActivity('Grep')).toBe('Running Grep')
    expect(helperActivity('mcp__github__search')).toBe('Running github · search')
    expect(helperActivity('waiting for a writer slot')).toBe('Waiting for a free writer slot')
    expect(helperFacts(h('h-1', { toolCalls: 3, inputTokens: 4000, outputTokens: 200, steers: 2 }))).toEqual(['3 calls', '4.2k tok', 'steered 2×'])
    expect(helperFacts(h('h-1', { toolCalls: 1 }))).toEqual(['1 call'])
    expect(helperElapsed(h('h-1'), 4000)).toBe('3.0s')
    expect(helperElapsed(h('h-1', { status: 'done', endedAt: iso(66_000) }), 999_999)).toBe('1m 05s')
    expect(helpersSub([h('h-1')])).toBe('1 running · they keep working while you chat')
    setLangPref('zh-CN')
    expect(helperActivity('writing')).toBe('正在撰写报告…')
    expect(helperActivity('Read')).toBe('正在运行 Read')
    expect(helperFacts(h('h-1', { steers: 1 }))).toContain('已引导 1 次')
    expect(helpersSub([h('h-1', { status: 'done' })])).toBe('全部结束 · 报告已交回智能体')
  })
  it('finds the approvals waiting inside the helper card', () => {
    const child = (id: string, status: string) => ({ kind: 'tool', id, name: 'Write', input: { file_path: 'NOTES.md' }, status })
    const items = [
      { kind: 'tool', id: 'tc-h-1', name: 'Task', status: 'done', agent: { items: [child('c1', 'done'), child('c2', 'awaiting')] } },
      { kind: 'tool', id: 'tc-h-2', name: 'Task', status: 'done', agent: { items: [child('c3', 'running')] } },
    ] as any
    expect(helperApprovals(items, h('h-1')).map((c) => c.id)).toEqual(['c2'])
    expect(helperApprovals(items, h('h-2'))).toEqual([])
    expect(helperApprovals(items, h('h-9'))).toEqual([])
    expect(approvalLine(child('c2', 'awaiting') as any)).toEqual({ tool: 'Write', target: 'NOTES.md' })
    expect(approvalLine({ name: 'Bash', input: { command: 'npm\n  test' } })).toEqual({ tool: 'Bash', target: 'npm test' })
    expect(approvalLine({ name: 'Ask', input: {} })).toEqual({ tool: 'Ask', target: '' })
  })
  it('report preview keeps short reports whole and closes an open fence', () => {
    expect(reportPreview('## Done\nall good')).toEqual({ text: '## Done\nall good', more: false })
    const long = ['# Notes', 'a', '```ts', 'x', 'y', 'z', 'w', '```', 'end'].join('\n')
    const p = reportPreview(long)
    expect(p.more).toBe(true)
    expect(p.text.endsWith('\n```')).toBe(true)
    expect((p.text.match(/```/g) ?? []).length % 2).toBe(0)
  })
  it('maps call ids and agent ids to helper ids', () => {
    const m = helperIds([h('h-1'), h('h-2')])
    expect(m.byCall.get('tc-h-2')).toBe('h-2')
    expect(m.byAgent.get('a-h-1')).toBe('h-1')
  })
})

describe('BL-115c helper card render', () => {
  it('shows status, activity, approval, steer box and stop for a live helper; report for a finished one', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const { HelperCard } = await import('../src/renderer/src/ui/Helpers')
    const noop = () => Promise.resolve()
    const ask = { kind: 'tool', id: 'c2', name: 'Write', input: { file_path: 'NOTES.md' }, status: 'awaiting' } as any
    const props = { now: 5000, stopping: false, onStop() {}, onSteer: noop, onAnswer() {}, onOpen() {} }
    const live = renderToStaticMarkup(createElement(HelperCard, { ...props, h: h('h-2', { role: 'build', description: 'Write release notes', activity: 'waiting for approval' }), approvals: [ask] }))
    expect(live).toContain('data-testid="helper-h-2"')
    expect(live).toContain('hl-card running awaiting')
    expect(live).toContain('Needs approval')
    expect(live).toContain('Write release notes')
    expect(live).toContain('<code class="mono">NOTES.md</code>')
    expect(live).toContain('hl-steer')
    expect(live).toContain('hl-stop')
    expect(live).not.toContain('hl-report')
    const done = renderToStaticMarkup(createElement(HelperCard, { ...props, h: h('h-1', { status: 'done', endedAt: iso(3000), report: 'Found **3** call sites' }), approvals: [] }))
    expect(done).toContain('hl-report')
    expect(done).toContain('<strong>3</strong>')
    expect(done).not.toContain('hl-steer')
    expect(done).not.toContain('hl-stop')
    setLangPref('zh-CN')
    const zh = renderToStaticMarkup(createElement(HelperCard, { ...props, h: h('h-1', { activity: 'Grep' }), approvals: [] }))
    expect(zh).toContain('正在运行 Grep')
    expect(zh).toContain('引导 h-1')
  })

  it('BL-115c slice 3: auto-continue line and switch note, also in Chinese', () => {
    expect(autoContinueLine({ helpers: ['h-1'] })).toEqual({ tone: 'auto', text: 'Continued on its own after helper h-1 finished' })
    expect(autoContinueLine({ helpers: ['h-1', 'h-2'] }).text).toBe('Continued on its own after helpers h-1, h-2 finished')
    expect(autoContinueLine({ helpers: ['h-3'], skipped: 'limit' })).toMatchObject({ tone: 'skip', text: expect.stringMatching(/^Helper h-3 finished — not continuing on its own after 3 automatic turns in a row\. Send a message to use its report\.$/) })
    expect(autoContinueLine({ helpers: ['h-3'], skipped: 'spend' }).text).toMatch(/spending limit is reached/)
    expect(autoContinueNote(false)).toBe('Reports wait for your next message.')
    setLangPref('zh-CN')
    expect(autoContinueLine({ helpers: ['h-1'] }).text).toBe('助手 h-1 完成后已自动继续')
    expect(autoContinueLine({ helpers: ['h-1'], skipped: 'spend' }).text).toBe('助手 h-1 已完成——今日花费已达上限，不会自动继续。')
    expect(autoContinueNote(true)).toBe('对话空闲时，读取它们的报告并接着做——最多连续 3 次。')
  })
})
