// @vitest-environment jsdom
import type { AgentClient, ChatItem, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { setFold } from '../src/renderer/src/lib/fold-mode'
import { displayResult, displayTarget } from '../src/renderer/src/lib/fold-canvas'
import { activeWave } from '../src/renderer/src/lib/split-waves'
import { findSplitTask, splitTasks } from '../src/renderer/src/lib/split-retries'
import { isWorkChild, repeatedWorkError, workMemberIds, workPath, workReceipt, workUrl } from '../src/renderer/src/lib/work-team'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { FoldWaveLeaf } from '../src/renderer/src/ui/FoldWaveLeaf'
import { GenericApproval, verb } from '../src/renderer/src/ui/Tool'
import { WorkTeamCard } from '../src/renderer/src/ui/WorkTeam'
import { WorkCheckpoint, currentCheckpoint } from '../src/renderer/src/ui/WorkCheckpoint'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: SplitTaskState = { id: 't1', description: '归集数据', wave: 1, workKind: 'table', status: 'done', tests: 'not-reported', prompt: 'private prompt' }
const tasks: SplitTaskState[] = [
  base, { ...base, id: 't2', workKind: 'web', description: '查阅网页' },
  { ...base, id: 't3', workKind: 'review', description: '交叉复核', wave: 2, from: ['t1', 't2'], review: 'complete' },
]
const files = [
  { path: 'Report.docx', bytes: 2110, digest: 'a'.repeat(64), format: 'docx' },
  { path: 'Report.xlsx', bytes: 4890, digest: 'b'.repeat(64), format: 'xlsx' },
]
const sources = [{ label: '政策', ref: 'https://example.com/explain?lang=zh' }, { label: '汇总表', ref: 'data/in.csv' }]
const tables = [{ path: 'data/in.csv', rows: 10, values: [['华东', 60.45], ['华北', null]], columns: ['区域', '总额'], summary: '共 10 行，2 组' }]
const data = { status: 'done', workId: 'wt', title: '季度汇总', tasks, summary: '华东最高', files, sources, tables }
const item: ToolItem = {
  kind: 'tool', name: 'WorkTeam', id: 'wt', status: 'done', parallel: [base],
  input: { tasks, prompt: 'private input' }, output: JSON.stringify(data) + '\nJobs',
}
const live: ToolItem = { ...item, status: 'running', parallel: [{ ...base, status: 'running' }], output: undefined }
const office: ToolItem = {
  kind: 'tool', name: 'OfficeExport', id: 'office', status: 'awaiting', input: { name: 'Report', format: 'both' },
  permission: { requestId: 'r', safety: true, reason: 'Confirm the report and destination files for this export.' },
}
const rows = tasks.map(t => ({ id: t.id + '-child', toolCallId: t.id, role: 'analyst', description: t.description, steps: 1, state: 'done' as const }))
const fileStat = vi.fn(), editor = { open: vi.fn() }, onOpen = vi.fn(), peek = { open: vi.fn() }
const client = { fileStat } as unknown as AgentClient
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div')
  host.className = 'main'
  document.body.append(host)
  root = createRoot(host)
  setLangPref('zh-CN')
  setFold(true)
  vi.resetAllMocks()
  vi.stubGlobal('agent', { editor })
  fileStat.mockImplementation(async (_, path) => ({ ok: true, rel: path, size: files.find(f => f.path === path)?.bytes }))
  editor.open.mockResolvedValue({ ok: true })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  setLangPref('en')
  localStorage.clear()
})
const find = (selector: string) => host.querySelector<HTMLElement>(selector)
const onReviewLesson = vi.fn()
const render = (tool = item, items: ChatItem[] = [tool]) => act(async () => {
  root.render(createElement(PeekCtx.Provider, { value: peek }, createElement(WorkTeamCard, { item: tool, items, rows, client, cwd: '/private/workspace', onOpen, onReviewLesson })))
})

describe('general task receipts', () => {
  it.each(['BrowserOpen', 'BrowserFollow'])('shows the complete resolved address before each %s', name => {
    const preview = 'https://example.org/' + 'path/'.repeat(60) + '?chapter=last'
    const input = name === 'BrowserOpen' ? { url: preview } : { pageId: 'secret-page', link: 3 }
    const reason = name === 'BrowserOpen' ? 'Confirm this page in the isolated browser.' : 'Confirm the next linked page in the isolated browser.'
    const t = { ...office, name, input, preview, permission: { ...office.permission!, reason } }
    const html = renderToStaticMarkup(createElement(GenericApproval, { t, onAnswer: vi.fn() }))
    expect(html).toContain(preview)
    expect(html).toContain('打开其他页面需要再次确认')
    expect(html).toContain('safety-allow')
    expect(html).not.toMatch(/secret-page|approve_always|Confirm the|Confirm this/)
    const output = JSON.stringify({ pageId: 'secret-page', title: '费率表', url: preview, lines: ['调整后的费率'], links: [{ link: 2, url: 'https://example.org/next' }] })
    expect(displayResult({ ...t, status: 'done', output })).toBe(['费率表', preview, '调整后的费率'].join('\n'))
  })

  it('uses only the current plan and confirmed receipt for applied lessons and teaching actions', async () => {
    const plan = { lessons: [{ id: 'hidden-id', title: '先核税率' }], planningRetries: 1 }
    await render({ ...live, input: plan })
    expect(find('[data-testid=work-lessons-used]')?.textContent).toContain('先核税率')
    expect(find('[data-testid=work-planning-retries]')).not.toBeNull()
    expect(find('[data-testid=work-lesson-review]')).toBeNull()
    expect(host.innerHTML).not.toContain('hidden-id')
    const done = { ...data, ...plan, tasks: [...tasks, { ...base, id: 'review', workKind: 'review', reviewNote: '核对税率' }, { ...base, id: 'repair', repair: true }],
      files: [{ ...files[0], path: 'Report.pptx', format: 'pptx' }] }
    await render({ ...item, output: JSON.stringify(done) })
    expect(find('[data-testid=work-artifact][data-format=pptx]')?.textContent).toContain('Report.pptx')
    expect(find('[data-testid=work-lessons-used]')?.textContent).toContain('先核税率')
    act(() => find('[data-testid=work-lesson-review]')!.click())
    expect(onReviewLesson).toHaveBeenCalledWith(item.id)
    await render({ ...item, output: JSON.stringify({ ...done, lessonsOff: true }) })
    expect(find('[data-testid=work-lesson-review]')).toBeNull()
    await render({ ...item, output: JSON.stringify({ ...done, privateWork: true, lessons: [] }), input: plan })
    expect(find('[data-testid=work-lesson-review]')).toBeNull()
    expect(find('[data-testid=work-lessons-used]')).toBeNull()
  })

  it('hydrates all rounds, opens child sessions, table data and evidence without revealing assignment prompts', async () => {
    await render()
    expect(host.querySelectorAll('[data-testid=work-member]')).toHaveLength(3)
    expect(find('[data-testid=work-handoff]')!.textContent).toContain('01 · 02')
    expect(find('[data-testid=work-summary]')!.hasAttribute('open')).toBe(false)
    expect(find('[data-testid=work-sources] a')!.getAttribute('href')).toBe(sources[0]!.ref)
    expect(host.innerHTML).not.toMatch(/private|prompt/)
    expect(displayTarget(item, [])).toBe('综合任务 · 3 项任务')
    expect(displayResult(item)).not.toMatch(/private|prompt/)
    const task = findSplitTask({ taskId: 't2', toolCallId: item.id, sessionId: 's' })
    await act(async () => task!.click())
    expect(onOpen).toHaveBeenCalledWith('t2-child')
    await act(async () => find('[data-testid=work-table] summary')!.click())
    expect(find('table')!.textContent).toContain('华东60.45')
    expect(find('table')!.textContent).toContain('华北—')
    await act(async () => find('.wt-peek')!.click())
    await act(async () => find('[data-testid=work-sources] button')!.click())
    expect(peek.open).toHaveBeenCalledTimes(2)
    expect(peek.open).toHaveBeenCalledWith({ path: 'data/in.csv' })
  })

  it('distinguishes multiple calculations on a changed source and explains a limited preview', async () => {
    const first = { ...tables[0]!, changed: true, resultRows: 43, truncated: true, summary: 'sum(总价) · 状态 eq "有效" · 原始 10 行' }
    const second = { ...tables[0]!, changed: true, summary: 'sum(总价) · 项目 eq "配送" · 原始 10 行' }
    const updated = { ...data, tables: [first, second], sources: [sources[0], { ...sources[1], changed: true }] }
    await render({ ...item, output: JSON.stringify(updated) })
    const headings = Array.from(host.querySelectorAll('[data-testid=work-table] summary'), el => el.textContent)
    expect(headings[0]).toContain('数据核算 01')
    expect(headings[0]).toContain('状态 = "有效"')
    expect(headings[1]).toContain('项目 = "配送"')
    expect(host.textContent).toContain('当前预览前 2 行，共 43 行结果。')
    expect(host.querySelectorAll('[data-testid=work-table] [data-testid=work-updated]')).toHaveLength(2)
    expect(host.querySelectorAll('.wt-source [data-testid=work-updated]')).toHaveLength(1)
    expect(find('[data-testid=work-sources] summary')!.textContent).toContain('已更新')
    expect(isWorkChild([item], 't1')).toBe(true)
    expect(isWorkChild([item], 't3')).toBe(true)
    expect(isWorkChild([item], 'unrelated-child')).toBe(false)
  })

  it('restores a checkpoint from the latest interrupted result or saved metadata only', async () => {
    const point = { version: 1 as const, workId: 'call_4', sessionId: 'alpha', title: '核价', stage: 'review' as const, completed: 2, total: 3, research: true as const }
    const result = { version: 1, workId: point.workId, sessionId: point.sessionId, status: 'blocked', checkpoint: point }
    const stopped: ToolItem = { ...item, id: point.workId, status: 'error', isError: true, output: JSON.stringify(result) }
    expect(currentCheckpoint('alpha', [], point)).toEqual(point)
    expect(currentCheckpoint('alpha', [stopped], undefined)).toEqual(point)
    expect(currentCheckpoint('alpha', [{ ...stopped, output: 'Error: interrupted' }], point)).toEqual(point)
    expect(currentCheckpoint('beta', [stopped], point)).toBeUndefined()
    expect(currentCheckpoint('alpha', [stopped, { ...stopped, id: 'call_5' }], point)).toBeUndefined()
    expect(currentCheckpoint('alpha', [{ ...stopped, output: JSON.stringify({ ...result, status: 'done' }) }], point)).toBeUndefined()
    expect(currentCheckpoint('alpha', [{ ...stopped, output: JSON.stringify({ ...result, checkpoint: undefined }) }], point)).toBeUndefined()
    expect(currentCheckpoint('alpha', [], { ...point, stage: 'anything' })).toBeUndefined()
    expect(currentCheckpoint('alpha', [], { ...point, completed: 10 })).toBeUndefined()
    const onContinue = vi.fn()
    await act(async () => root.render(createElement(WorkCheckpoint, { point, locked: false, onContinue })))
    expect(host.textContent).toContain('交叉核验 · 2/3')
    expect(host.textContent).toContain('每次联网和导出均需重新确认')
    act(() => find('[data-testid=work-retry]')!.click())
    expect(onContinue).toHaveBeenCalledOnce()
    await act(async () => root.render(createElement(WorkCheckpoint, { point, locked: true, onContinue })))
    expect(find('[data-testid=work-retry]')!.hasAttribute('disabled')).toBe(true)
  })

  it('marks checked and reused results and reveals document originals without text preview', async () => {
    const resumed = {
      ...data, tasks: [{ ...base, reused: true }, { ...tasks[1], rechecked: true }],
      sources: [{ label: '报价', ref: '报价.xlsx', detail: 'XLSX · 供应商' }, { label: '合同', ref: '合同.pdf', detail: 'PDF · 第 2 页' }],
      tables: [{ ...tables[0], path: '报价.xlsx', sheet: '供应商', detail: 'XLSX · 供应商', summary: 'XLSX · 供应商 · sum(金额) · 按 供应商 分组' }],
    }
    const retry = { ...item, input: { ...item.input, retry: 'call_old' }, output: JSON.stringify(resumed) }
    await act(async () => root.render(createElement(PeekCtx.Provider, { value: { ...peek, cwd: '/private/workspace' } },
      createElement(WorkTeamCard, { item: retry, items: [retry], rows, client, onOpen }))))
    expect(find('[data-testid=work-team]')!.dataset.retry).toBe('true')
    expect(find('[data-reused=true]')!.textContent).toContain('已沿用')
    expect(find('[data-rechecked=true]')!.textContent).toContain('已重查')
    expect(host.textContent).toContain('PDF · 第 2 页')
    expect(host.textContent).toContain('金额求和')
    expect(find('[data-testid=work-sheet]')!.textContent).toContain('报价.xlsx · 供应商')
    await act(async () => find('button.wt-source')!.click())
    expect(editor.open).toHaveBeenCalledWith('/private/workspace', '报价.xlsx', undefined, undefined, 'reveal')
    expect(peek.open).not.toHaveBeenCalled()
  })

  it('shows the actual search terms and destination, and labels in-page tools as local work', async () => {
    const search: ToolItem = { ...office, name: 'WebSearch', input: { query: '采购 报价' }, preview: 'DuckDuckGo · html.duckduckgo.com\n采购 报价' }
    const approval = renderToStaticMarkup(createElement(GenericApproval, { t: search, onAnswer: vi.fn() }))
    expect(approval).toContain('html.duckduckgo.com')
    expect(approval).toContain('采购 报价')
    expect(approval).toContain('打开搜索结果前会再次询问')
    expect(verb({ ...search, name: 'PageRead', status: 'running' })).toContain('重读')
    expect(verb({ ...search, name: 'PageFind', status: 'running' })).toContain('页内查找')
  })

  it('reveals an existing file only, checking its path and byte length again on click', async () => {
    await render()
    expect(fileStat).toHaveBeenCalledTimes(2)
    await act(async () => find('button[data-format=docx]')!.click())
    expect(editor.open).toHaveBeenCalledWith('/private/workspace', 'Report.docx', undefined, undefined, 'reveal')
    fileStat.mockResolvedValueOnce({ ok: true, rel: 'Report.xlsx', size: 12 })
    await act(async () => find('button[data-format=xlsx]')!.click())
    expect(editor.open).toHaveBeenCalledTimes(1)
    expect(find('button[data-format=xlsx]')).toBeNull()
    expect(find('[data-format=xlsx]')!.textContent).toContain('大小已变化')
  })

  it('keeps missing or denied files non-actionable, and never derives exports from permission previews', async () => {
    fileStat.mockResolvedValue({ ok: false, code: 'missing' })
    await render()
    expect(find('button[data-testid=work-artifact]')).toBeNull()
    expect(find('[data-format=xlsx]')!.textContent).toContain('文件不可用')
    await render(live, [live, office])
    expect(find('[role=status]')!.textContent).toContain('等待导出授权')
    expect(find('[data-testid=work-artifact]')).toBeNull()
    expect(find('[data-testid=work-receipt]')).toBeNull()
    const approval = renderToStaticMarkup(createElement(GenericApproval, { t: office, onAnswer: vi.fn() }))
    expect(approval).toContain('Report.docx')
    expect(approval).toContain('Report.xlsx')
    expect(approval).toContain('请确认报告内容')
    expect(approval).toContain('safety-allow')
    expect(approval).not.toContain('approve_always')
    expect(verb(office)).toBe('请求导出')
  })

  it('rejects path traversal, credentials, incomplete files, malformed tables and unsupported URIs', async () => {
    for (const raw of ['../a', '/outside/file', 'C:\\work\\file', 'folder/../file', 'data:text/plain,hi']) expect(workPath(raw)).toBe('')
    for (const raw of ['javascript:alert(1)', 'https://user:pass@site.com', 'https://site.com/?token=private', 'http://site.com']) expect(workUrl(raw)).toBeUndefined()
    const broken = { ...data, sources: [{ ref: 'javascript:private' }], files: [{ ...files[0], path: '../private.docx' }, { ...files[0], bytes: 0 }], tables: [{ ...tables[0], values: [[{}]] }] }
    const tool = { ...item, output: JSON.stringify(broken) }
    await render(tool)
    expect(workReceipt(tool)).toMatchObject({ files: [], tables: [], sources: [] })
    expect(fileStat).not.toHaveBeenCalled()
    expect(host.innerHTML).not.toContain('private')
    expect(renderToStaticMarkup(createElement(GenericApproval, { t: { ...item, status: 'awaiting' }, onAnswer: vi.fn() }))).not.toContain('private')
  })

  it('keeps pending approvals visible and cancels planning or running animation on interruption', async () => {
    const child: ToolItem = { kind: 'tool', id: 't1', name: 'Task', status: 'running', input: {} }
    expect(workMemberIds([live, child], rows).has('t1')).toBe(true)
    expect(workMemberIds([live, child], [{ ...rows[0]!, state: 'awaiting' }]).size).toBe(0)
    expect(workMemberIds([live, { ...child, status: 'awaiting' }], rows).size).toBe(0)
    expect(workMemberIds([live, { kind: 'user', id: 'u', text: 'new' }, child], rows).size).toBe(0)
    const error = { ...item, status: 'error' as const, output: 'Error: ' + JSON.stringify({ ...data, status: 'blocked', error: '任务中断', tasks: [{ ...base, status: 'running', review: 'planning' }] }) }
    await render(error)
    expect(splitTasks(error)[0]).toMatchObject({ status: 'interrupted', review: 'blocked' })
    expect(find('[data-state=interrupted]')).toBeTruthy()
    expect(host.textContent).toContain('任务中断')
    expect(activeWave([error])!.planning).toBe(false)
    expect(find('[data-testid=work-artifact]')).toBeNull()
    await render({ ...item, status: 'denied' })
    expect(find('[data-testid=work-member]')).toBeNull()
    expect(find('[data-testid=work-receipt]')).toBeNull()
  })

  it('reports a blocked review once while preserving unrelated errors and the child transcript', async () => {
    const text = '[BLOCKED] 缺少报价日期'
    const blocked: ToolItem = { ...item, status: 'error', isError: true, output: JSON.stringify({ ...data, status: 'blocked', error: text,
      tasks: tasks.map(task => task.id === 't3' ? { ...task, status: 'failed', error: text } : task) }) }
    const review: ToolItem = { kind: 'tool', name: 'Task', id: 't3', status: 'error', input: {}, isError: true, output: text }
    const failure = { kind: 'error' as const, id: 'err', text }
    const items = [blocked, review, failure]
    expect(workMemberIds(items, rows).has('t3')).toBe(true)
    expect(repeatedWorkError(items, failure)).toBe(true)
    expect(repeatedWorkError([blocked, { kind: 'user', text: 'new', id: 'turn' }, failure], failure)).toBe(false)
    expect(workMemberIds([blocked, { ...review, output: 'other failure' }], rows).has('t3')).toBe(false)
    await render(blocked, items)
    expect(host.textContent).toContain('缺少报价日期')
    expect(host.textContent).not.toContain('[BLOCKED]')
    await act(async () => root.render(createElement(FoldWaveLeaf, { team: activeWave(items)!, items, rows, onOpen })))
    expect(host.textContent).toContain('查看原因')
    expect(host.textContent).not.toContain('查看成果')
  })

  it('draws real handoffs and restores a completed team in English', async () => {
    setLangPref('en')
    const team = activeWave([item])!
    await act(async () => root.render(createElement(FoldWaveLeaf, { team, items: [item], rows, onOpen })))
    expect(find('[data-testid=fold-wave]')!.dataset.round).toBe('2')
    expect(host.querySelectorAll('.fc-flow path')).toHaveLength(2)
    expect(host.textContent).toContain('Round 2')
    await render()
    expect(host.textContent).toContain('Completed · 3/3')
    expect(host.textContent).toContain('Calculations')
    expect(host.textContent).toContain('Sources')
  })
})

describe('verified native actions and correction', () => {
  it('labels the corrected row, shows the reason, preserves up to five real rounds, and displays PDF', async () => {
    const pdf = { path: 'Report.pdf', format: 'pdf', bytes: 4000, digest: 'a'.repeat(64) }
    const rows = [
      { ...base, workKind: 'browser', superseded: true },
      { ...tasks[2], wave: 3, reviewNote: '报价缺少运费' },
      { ...base, id: 'fixed', wave: 4, repair: true, description: '按含运费口径重算' },
      { ...tasks[2], id: 'approved', wave: 5, description: '纠错复核' },
    ]
    const tool = { ...item, output: JSON.stringify({ ...data, tasks: rows, files: [...files, pdf] }) }
    expect(activeWave([tool])?.wave).toBe(5)
    await render(tool)
    expect(find('[data-repair=true]')!.textContent).toContain('按含运费口径重算')
    expect(find('[data-superseded=true]')!.textContent).toContain('已替换')
    expect(find('[data-testid=work-review-note]')!.textContent).toContain('报价缺少运费')
    expect(find('[data-format=pdf]')!.textContent).toContain('Report.pdf')
    expect(displayResult({ ...office, name: 'OfficePDF', status: 'done', output: JSON.stringify({ files: [pdf] }) })).toBe('Report.pdf')
  })

  it('distinguishes a saved partial export from the unapproved PDF', async () => {
    const blocked = { ...item, status: 'error' as const, isError: true, output: JSON.stringify({ ...data, status: 'blocked', error: 'PDF 未生成。' }) }
    await render(blocked)
    expect(host.textContent).toContain('部分文件已生成')
    expect(host.textContent).toContain('PDF 未生成')
    expect(find('[data-format=pdf]')).toBeNull()
    expect(find('[data-format=docx]')).not.toBeNull()
    expect(workReceipt({ ...blocked, id: 'different' })?.files).toEqual([])
  })

  it.each([
    ['OfficeSlides', { name: '报价' }, 'Confirm PowerPoint export with LibreOffice.', '报价.pptx', '验证幻灯片'],
    ['BrowserInspect', { file_path: '报价.html' }, 'Confirm local HTML inspection in an isolated browser.', '报价.html', '隔离的浏览器'],
    ['OfficePDF', { file_path: '报价.xlsx' }, 'Confirm PDF conversion with LibreOffice.', '报价.xlsx', '允许用 LibreOffice Calc 将工作簿转为 PDF 吗？'],
    ['OfficePDF', { file_path: '报价.docx' }, 'Confirm PDF conversion with LibreOffice.', '报价.docx', '读取本轮生成的文档'],
    ['OfficePDF', { name: '报价' }, 'Confirm PDF export with LibreOffice.', '报价.pdf', '在当前项目中创建 PDF'],
  ] as const)('describes a one-time %s permission in context', (name, input, reason, path, translated) => {
    const tool = { ...office, name, input, permission: { ...office.permission!, reason } }
    const html = renderToStaticMarkup(createElement(GenericApproval, { t: tool, onAnswer: vi.fn() }))
    expect(html).toContain(path)
    expect(html).toContain(translated)
    expect(html).toContain('safety-allow')
    expect(html).not.toContain('approve_always')
  })
})
