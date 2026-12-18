import type { AgentClient, ChatItem, ToolItem } from '@ode/client'
import type { SplitTaskState } from '@ode/core'
import { ArrowUpRight, BookMarked, Check, ChevronDown, CircleAlert, Copy, FileText, FolderOpen, Globe, Monitor, RotateCcw, Layers3, NotebookText, Link2, ShieldCheck, Table2, TimerReset } from 'lucide-react'
import { useContext, useEffect, useState } from 'react'
import { useLocale } from '../i18n/react'
import type { AgentRow } from '../lib/agents'
import { InspectFold, inspectMember, restricted, SelectedFold } from '../lib/fold-inspector'
import { fmtSize } from '../lib/file-refs'
import { splitTasks, teamOutput } from '../lib/split-retries'
import { WorkPreviewButton } from './WorkPreview'
import { waveLabel, waveSources } from '../lib/split-waves'
import { extendedRun, roster } from '../lib/work-long'
import { calculationLabel, workPath, workReceipt, workUrl, type WorkFile, type WorkSource, type WorkTable } from '../lib/work-team'
import { PeekCtx } from './FilePeek'
import { Comparison } from './WorkInsight'
import { councilRole } from '../lib/work-council'
import { CouncilEntry } from './WorkCouncil'
import './work-team.css'

type Environment = { cwd?: string; client?: AgentClient }
type Props = Environment & { previewSid?: string; item: ToolItem; items: ChatItem[]; rows: AgentRow[]; paused?: boolean; onOpen(id: string): void; onReviewLesson?(id: string): void; onReviewBaseline?(id: string): void }
const uiName = (path: string) => workPath(path).split('/').pop()
const colors = ['blue', 'green', 'orange', 'lilac'] as const
const number = (i: number) => String(i + 1).padStart(2, '0')

function Member({ task, index, row, tasks, paused, onOpen, team, council }: {
  council?: boolean
  team: string
  task: SplitTaskState; index: number; row?: AgentRow; tasks: SplitTaskState[]; paused?: boolean; onOpen(id: string): void
}) {
  const zh = useLocale().locale === 'zh-CN'
  const inspect = useContext(InspectFold)
  const selected = useContext(SelectedFold)
  const from = waveSources(task)
  const parents = tasks.flatMap((other, i) => from.includes(other.id) ? [number(i)] : [])
  const Icon = task.repair || task.recoveredFrom ? RotateCcw : task.workKind === 'browser' ? Monitor : task.workKind === 'web' ? Globe : task.workKind === 'table' ? Table2 : task.workKind === 'review' ? ShieldCheck : FileText
  const state = task.superseded ? 'done' : task.status === 'running' && row?.state === 'awaiting' ? 'awaiting' : task.status === 'running' && paused ? 'paused' : task.status
  const text = {
    done: task.superseded ? zh ? '已替换' : 'Superseded' : task.reused ? zh ? '已沿用' : 'Reused' : task.rechecked ? zh ? '已重查' : 'Rechecked' : zh ? '已完成' : 'Done', running: zh ? '执行中' : 'Working', failed: zh ? '失败' : 'Failed',
    interrupted: zh ? '已中断' : 'Stopped', queued: zh ? '排队中' : 'Queued', paused: zh ? '已暂停' : 'Paused', awaiting: zh ? '等待授权' : 'Needs approval',
  }[state]
  const label = waveLabel(task.description)
  const content = <>
    <span className="wt-index" data-color={colors[index % colors.length]}>{number(index)}</span>
    <Icon aria-hidden size={15} /><bdi>{task.repair && (zh ? '纠错 · ' : 'Correction · ')}{label}</bdi>
    {!!parents.length && <span className="wt-from" data-testid="work-handoff" title={parents.join(' · ')}>
      {parents.length > 4 ? zh ? '接收 ' + parents.length + ' 项' : 'From ' + parents.length + ' tasks' : (zh ? '接收 ' : 'From ') + parents.join(' · ')}
    </span>}
    <span className="wt-state">{state === 'done' && <Check size={13} aria-hidden />}{text}</span>
    {(row || inspect) && <ArrowUpRight size={14} aria-hidden />}
  </>
  const props = { 'aria-current': selected?.team === team && selected.task === task.id, className: 'wt-member', 'data-testid': 'work-member', 'data-split-task': task.id, 'data-state': state, 'data-round': task.wave,
    'data-insight': !!task.insight, 'data-recovery': !!task.recoveredFrom, 'data-repair': task.repair, 'data-superseded': task.superseded, 'data-reused': task.reused, 'data-rechecked': task.rechecked }
  if (council && councilRole(task)) {
    const open = inspect ? () => inspect({ team, task: task.id }) : row ? () => onOpen(row.id) : undefined
    return <div {...props} className="wc-slot" data-role={task.council}>
      <CouncilEntry task={task} tasks={tasks} index={index} active={state === 'running'} status={text}
        current={props['aria-current']} open={open} />
    </div>
  }
  const action = inspect ? zh ? '在工作画布中查看' : 'Inspect on canvas' : zh ? '打开子会话' : 'Open child session'
  return row || inspect ? <button {...props} type="button" onClick={() => inspect ? inspect({ team, task: task.id }) : row && onOpen(row.id)}
    title={action + ' · ' + label}>{content}</button> :
    <div {...props} tabIndex={-1}>{content}</div>
}

function Updated() {
  const zh = useLocale().locale === 'zh-CN'
  return <span className="wt-updated" data-testid="work-updated" title={zh ? '与上次任务相比，来源内容已变化' : 'Source content changed since the prior task'}>
    {zh ? '已更新' : 'Updated'}
  </span>
}

const binaryDocument = (path: string) => /\.(?:pdf|docx|xlsx|pptx|png)$/i.test(path)

/** Text preview cannot render Office files. Reveal the original via the
 * desktop bridge, or offer a relative path when running in the browser. */
function useSourceAction(path: string) {
  const zh = useLocale().locale === 'zh-CN'
  const peek = useContext(PeekCtx)
  const [result, setResult] = useState<{ path: string; ok: boolean }>()
  if (!path || !peek) return
  if (!binaryDocument(path)) return {
    label: zh ? '查看原始数据' : 'View original data',
    click: () => peek.open({ path }),
    icon: <ArrowUpRight size={14} aria-hidden />,
  }
  const editor = window.agent?.editor
  const root = peek.cwd
  const reveal = !!editor && !!root
  if (!reveal && !navigator.clipboard?.writeText) return
  const label = reveal ? zh ? '在文件夹中显示' : 'Show in folder' : zh ? '复制相对路径' : 'Copy relative path'
  const status = result?.path === path ? result.ok ? zh ? '路径已复制' : 'Path copied' : zh ? '操作失败' : 'Action failed' : ''
  return {
    label, status,
    icon: reveal ? <FolderOpen size={14} aria-hidden /> : <Copy size={14} aria-hidden />,
    click: async () => {
      try {
        if (reveal) {
          const opened = await editor.open(root, path, undefined, undefined, 'reveal')
          setResult(opened.ok ? undefined : { path, ok: false })
        } else {
          await navigator.clipboard.writeText(path)
          setResult({ path, ok: true })
        }
      } catch { setResult({ path, ok: false }) }
    },
  }
}

function Source({ source, index }: { source: WorkSource; index: number }) {
  const url = workUrl(source.ref)
  const path = workPath(source.ref)
  const name = url?.hostname ?? uiName(path)
  const label = waveLabel(source.label)
  const detail = waveLabel(source.detail)
  const action = useSourceAction(path)
  const content = <>
    <span>{number(index)}</span>{url ? <Globe size={14} aria-hidden /> : <FileText size={14} aria-hidden />}
    <bdi>{label || name}</bdi>{label && label !== name && <small>{name}</small>}
    {(action?.status || detail) && <small data-testid="work-source-detail" aria-live="polite">{action?.status || detail}</small>}
    {source.changed === true && <Updated />}
    {url ? <ArrowUpRight size={14} aria-hidden /> : action?.icon}
  </>
  if (url) return <a className="wt-source" href={url.href} title={url.href} target="_blank" rel="noreferrer noopener">{content}</a>
  return action ? <button className="wt-source" type="button" title={action.label + ' · ' + path} onClick={action.click}>{content}</button> :
    <div className="wt-source">{content}</div>
}

export function TableResult({ table, expanded, index, inCanvas }: { table: WorkTable; expanded?: boolean; index?: number; inCanvas?: boolean }) {
  const zh = useLocale().locale === 'zh-CN'
  const path = workPath(table.path)
  const host = workUrl(table.path)?.hostname
  const action = useSourceAction(path)
  const sheet = waveLabel(table.sheet || table.detail)
  const { detail, hint, raw, title } = calculationLabel(table.summary, zh, table.detail, inCanvas)
  const count = table.resultRows
  const limited = table.truncated && typeof count === 'number' && count > table.values.length
  const numeric = table.columns.map((_, i) => table.values.some(row => typeof row[i] === 'number'))
  return <details className="wt-detail" data-testid="work-table" open={expanded}>
    <summary><Table2 size={15} aria-hidden /><strong>{zh ? '数据核算' : 'Calculations'}{index !== undefined && ' ' + number(index)}</strong>
      <bdi>{inCanvas ? sheet || hint : [hint, sheet, host ?? uiName(path)].filter(Boolean).join(' · ')}</bdi>
      {table.changed === true && <Updated />}
      <span className="wt-input-count">{zh ? '原始 ' + table.rows + ' 行' : table.rows + (table.rows === 1 ? ' input row' : ' input rows')}</span><ChevronDown size={14} aria-hidden /></summary>
    <div className="wt-table">
      {sheet && !inCanvas && <p data-testid="work-sheet">{host ?? uiName(path)} · {sheet}</p>}
      {detail && <p>{detail}</p>}
      {limited && <p>{zh ? '当前预览前 ' + table.values.length + ' 行，共 ' + count + ' 行结果。' :
        'Preview of the first ' + table.values.length + ' of ' + count + ' result rows.'}</p>}
      <div className="wt-scroll" tabIndex={0} role="region" aria-label={host ?? uiName(path)}>
        <table><thead><tr>{table.columns.map((name, i) => <th key={i} scope="col" data-numeric={numeric[i]}>{inCanvas && name === raw && i === table.columns.length - 1 ? title : waveLabel(name)}</th>)}</tr></thead>
          <tbody>{table.values.map((row, i) => <tr key={i}>{row.map((value, j) =>
            <td key={j} data-numeric={typeof value === 'number'}>{value == null ? '—' : typeof value === 'number' ? value : waveLabel(value)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {action && <button type="button" className="wt-peek" onClick={action.click}>
        {action.status || action.label}{action.icon}</button>}
    </div>
  </details>
}

type FileStatus = 'checking' | 'ready' | 'unavailable' | 'changed' | 'failed' | 'copied'
async function locate(client: AgentClient, cwd: string, file: WorkFile): Promise<FileStatus> {
  try {
    const stat = await client.fileStat(cwd, file.path)
    if (!stat.ok || workPath(stat.rel) !== workPath(file.path)) return 'unavailable'
    return stat.size === file.bytes ? 'ready' : 'changed'
  } catch { return 'unavailable' }
}

/** Office files are binary. Reveal the actual file via the desktop bridge,
 * never feed it to the text editor or infer its existence from a draft. */
function Artifact({ file, client, cwd }: Environment & { file: WorkFile }) {
  const zh = useLocale().locale === 'zh-CN'
  const [state, setState] = useState<FileStatus>('checking')
  const { path, bytes } = file
  const editor = window.agent?.editor
  useEffect(() => {
    let active = true
    setState('checking')
    if (client && cwd) {
      void locate(client, cwd, file).then(s => { if (active) setState(s) })
    } else setState('unavailable')
    return () => { active = false }
  }, [client, cwd, path, bytes])
  async function reveal() {
    if (!client || !cwd) return
    const result = await locate(client, cwd, file)
    if (result !== 'ready') return setState(result)
    try {
      if (editor) {
        const opened = await editor.open(cwd, path, undefined, undefined, 'reveal')
        if (!opened.ok) setState('failed')
      } else {
        await navigator.clipboard.writeText(path)
        setState('copied')
      }
    } catch { setState('failed') }
  }
  const status = {
    checking: zh ? '正在定位' : 'Locating', unavailable: zh ? '文件不可用' : 'Unavailable',
    changed: zh ? '大小已变化' : 'Size changed', failed: zh ? '操作失败' : 'Action failed',
    ready: fmtSize(bytes), copied: zh ? '路径已复制' : 'Path copied',
  }[state]
  const action = editor ? zh ? '在文件夹中显示' : 'Show in folder' : zh ? '复制相对路径' : 'Copy relative path'
  const canAct = (state === 'ready' || state === 'copied') && (editor || navigator.clipboard?.writeText)
  const content = <>
    <span aria-hidden className="wt-page">{file.format === 'docx' ? 'W' : file.format === 'pdf' ? 'PDF' : file.format === 'pptx' ? 'P' : file.format === 'png' ? 'PNG' : 'X'}</span>
    <span className="wt-file-name"><strong>{uiName(path)}</strong><small>{status}</small></span>
    {canAct && (editor ? <FolderOpen size={16} aria-hidden /> : <Copy size={14} aria-hidden />)}
  </>
  const props = { className: 'wt-file', 'data-testid': 'work-artifact', 'data-format': file.format, 'data-state': state }
  return canAct ? <button {...props} type="button" title={action} aria-label={action + ' · ' + uiName(path)} onClick={() => void reveal()}>{content}</button> :
    <div {...props}>{content}</div>
}

export function WorkTeamCard({ previewSid, item, items, rows, paused, client, cwd, onOpen, onReviewLesson, onReviewBaseline }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const denied = item.status === 'denied'
  const running = item.status === 'running'
  const tasks = denied ? [] : splitTasks(item)
  const receipt = workReceipt(item)
  const choice = receipt?.mode ?? item.input?.mode
  const mode = choice === 'quick' || choice === 'council' ? choice : undefined
  const council = mode === 'council'
  const firstReview = council ? tasks.findIndex(task => councilRole(task)) : -1
  const completed = previewSid && receipt?.done && !restricted(item) && mode !== 'quick' ? teamOutput(item.output) : undefined
  const preview = completed && completed.workId === item.id && completed.sessionId === previewSid && !completed.privateWork
  const insights = restricted(item) ? [] : running
    ? tasks.flatMap(task => task.insight && !task.superseded ? [task.insight] : [])
    : receipt?.insights ?? []
  const extended = extendedRun(item, tasks)
  const current = tasks.filter(t => t.wave === tasks.at(-1)?.wave)
  const prior = tasks.length - current.length
  const stats = extended && roster(current, rows, paused)
  const earlier = firstReview < 0 ? prior : Math.min(prior, firstReview)
  const history = extended && earlier > 4 ? earlier : 0
  const references = receipt ? receipt.lessons : item.input?.lessons
  const lessons = !denied && Array.isArray(references)
    ? references.filter(r => typeof r?.id === 'string' && r.id).map(r => waveLabel(r.title)).filter(Boolean) : []
  const retries = receipt ? receipt.planningRetries : item.input?.planningRetries
  const retry = !!item.input?.retry
  const lead = tasks.at(-1)
  const reviewNote = waveLabel(tasks.find(t => t.workKind === 'review' && t.reviewNote)?.reviewNote).replace(/^\[RECHECK\]\s*/i, '')
  const planning = running && tasks.some(t => t.review === 'planning' && !t.superseded)
  const exporting = running && items.slice(items.indexOf(item) + 1).findLast(it => it.kind === 'tool' && (it.name === 'OfficeExport' || it.name === 'OfficePDF' || it.name === 'OfficeSlides' || it.name === 'OfficeGraphic'))
  const office = exporting && exporting.kind === 'tool' ? exporting.status : undefined
  const waiting = running && rows.some(row => row.state === 'awaiting' && tasks.some(task => task.id === row.toolCallId))
  const done = tasks.filter(t => t.status === 'done' || t.superseded).length
  const status = denied ? zh ? '已拒绝' : 'Denied'
    : receipt?.done ? zh ? '已完成' : 'Completed'
    : !running ? zh ? '未完成' : 'Incomplete'
    : retry && !tasks.length ? zh ? '正在核对检查点' : 'Checking saved work'
    : office === 'awaiting' ? zh ? '等待导出授权' : 'Export needs approval'
    : office === 'running' ? zh ? '正在导出' : 'Exporting'
    : waiting ? zh ? '等待授权' : 'Needs approval'
    : paused ? zh ? '已暂停' : 'Paused'
    : lead?.recoveredFrom && lead.status === 'running' ? zh ? '核对表头重算' : 'Retrying calculation'
    : lead?.repair && lead.status === 'running' ? zh ? '正在纠错' : 'Correcting'
    : council && lead?.status === 'running' && lead.council === 'audit' ? zh ? '正在验收' : 'Auditing'
    : council && lead?.status === 'running' && lead.council === 'resolve' ? zh ? '回查原文' : 'Checking sources'
    : firstReview >= 0 && current.some(t => t.status === 'running') ? zh ? '正在会审' : 'In review'
    : council && lead?.verdict === 'revise' ? zh ? '正在修订' : 'Revising'
    : planning ? zh ? '正在评估结果' : 'Reviewing results'
    : tasks.length && done === tasks.length ? zh ? '正在汇总' : 'Summarizing'
    : lead?.wave ? zh ? '第 ' + lead.wave + ' 轮' : 'Round ' + lead.wave
    : zh ? '正在分配' : 'Assigning'
  const title = receipt?.title || (retry ? zh ? '从检查点继续' : 'Continue from checkpoint'
    : item.input?.resume ? zh ? '接续综合任务' : 'Continue general task' : zh ? '综合任务' : 'General task')
  const members = tasks.map((task, index) => <Member key={task.id} team={item.id} task={task} index={index}
    council={council && !!councilRole(task) && inspectMember(items, rows, { team: item.id, task: task.id })?.guarded === false}
    row={rows.find(r => r.toolCallId === task.id)} tasks={tasks} paused={paused} onOpen={onOpen} />)
  return <section className="work-team" data-testid="work-team" data-mode={mode} data-retry={retry} data-split-call={item.id} data-tool-id={item.id} aria-label={title}>
    <div className="wt-title">
      <Layers3 size={16} aria-hidden /><strong>{title}</strong>
      {mode && <b className="wc-mode" data-testid="work-mode-badge">{council ? zh ? '会审' : 'Council' : zh ? '速查' : 'Quick'}</b>}
      <span role="status">{status}{!!tasks.length && (running || receipt?.done) && ' · ' + done + '/' + tasks.length}</span>
    </div>
    {extended && stats && <div className="wt-extended" data-testid="work-long-summary" data-round={lead?.wave}
      data-running={stats.running} data-queued={stats.queued} data-recoveries={extended.recoveries}>
      <span><TimerReset size={14} aria-hidden />{zh ? '持续执行' : 'Extended run'}</span>
      {running && stats.concurrency && !planning && !office && <span>
        {zh ? '本轮并行上限 ' + stats.concurrency + ' 人' : 'Up to ' + stats.concurrency + ' at once'}
      </span>}
      {!running && !!lead?.wave && <span>{zh ? '共 ' + lead.wave + ' 轮' : 'Rounds ' + lead.wave}</span>}
      {!!extended.recoveries && <span data-testid="work-auto-recovered">
        {zh ? '自动恢复 ' + extended.recoveries + ' 次' : 'Auto-resumed × ' + extended.recoveries}
      </span>}
      {!!extended.retries && <span data-testid="work-transient-retries">
        {zh ? '连接重试 ' + extended.retries + ' 次' : 'Connection retries × ' + extended.retries}
      </span>}
    </div>}
    {!!lessons.length && <div className="wt-recheck wt-lessons" data-testid="work-lessons-used">
      <BookMarked size={14} aria-hidden />{zh ? '已参考经验' : 'Lessons used'} · <bdi>{lessons.join(' · ')}</bdi>
    </div>}
    {!denied && Number.isSafeInteger(retries) && retries > 0 && <div className="wt-recheck" data-testid="work-planning-retries">
      <RotateCcw size={14} aria-hidden />{zh ? '已重新规划' : 'Replanned'}
    </div>}
    {!!history && <details className="wt-history" data-testid="work-long-history">
      <summary><ChevronDown size={14} aria-hidden />{zh ? '此前的 ' + history + ' 项任务' : 'Earlier tasks · ' + history}</summary>
      {members.slice(0, history)}
    </details>}
    {firstReview >= 0 ? <>
      {members.slice(history, firstReview)}
      <div className="wc-exchange" data-testid="work-council" role="group" aria-label={zh ? '会审记录' : 'Council record'}>
        {members.slice(firstReview)}
      </div>
    </> : members.slice(history)}
    {mode === 'quick' && !denied && <p className="wc-quick" data-testid="work-quick-note">
      {zh ? '只读本地材料 · 未复核，不写入文件' : 'Local sources only · No independent review or file output'}
    </p>}
    {tasks.some(t => t.recoveredFrom && t.status === 'done') && <p className="wt-recheck" data-testid="work-recovered">
      <RotateCcw size={14} aria-hidden />{zh ? '已按原表表头修正列名并重算' : 'Column names corrected against the original header and recalculated'}
    </p>}
    {reviewNote && tasks.some(t => t.repair) && <p className="wt-recheck" data-testid="work-review-note">
      <RotateCcw size={14} aria-hidden />{zh ? '纠错原因 · ' : 'Correction requested · '}{reviewNote}
      {receipt?.canTeach && onReviewLesson && <button type="button" className="wt-learn" data-testid="work-lesson-review"
        aria-haspopup="dialog" onClick={() => onReviewLesson(item.id)}>{zh ? '查看纠错经验' : 'Review lesson'}<ArrowUpRight size={13} aria-hidden /></button>}</p>}
    {insights.slice(0, 3).map((value, i) => <Comparison value={value} key={i} running={running} />)}
    {receipt && <div className="wt-receipt" data-testid="work-receipt">
      {!!receipt.files.length && !receipt.done && <p className="wt-recheck">{zh ? '部分文件已生成' : 'Some files were created'}</p>}
      {!!receipt.files.length && <div className="wt-files">
        {receipt.files.map(file => preview && previewSid && client
          ? <div key={file.path + file.digest} className="wp-tile">
            <Artifact file={file} client={client} cwd={cwd} />
            <WorkPreviewButton sid={previewSid} client={client} reference={item.id} file={file} />
          </div>
          : <Artifact key={file.path + file.digest} file={file} client={client} cwd={cwd} />)}
      </div>}
      {receipt.summary && <details className="wt-detail" data-testid="work-summary">
        <summary><NotebookText size={15} aria-hidden /><strong>{zh ? '结果摘要' : 'Result summary'}</strong><bdi /><ChevronDown size={14} aria-hidden /></summary>
        <p className="wt-summary">{receipt.summary}</p>
      </details>}
      {receipt.tables.map((table, i) => <TableResult key={i} table={table} index={receipt.tables.length > 1 ? i : undefined} />)}
      {onReviewBaseline && receipt.canTeach && receipt.hasSamples && !restricted(item) &&
        <button type="button" className="wt-baseline" data-testid="work-baseline-review" aria-haspopup="dialog"
          onClick={() => onReviewBaseline(item.id)}>
          <BookMarked size={14} aria-hidden />{zh ? '查看并设置对比基线' : 'Review project baselines'}<ArrowUpRight size={13} aria-hidden />
        </button>}
      {!!receipt.sources.length && <details className="wt-detail" data-testid="work-sources">
        <summary><Link2 size={15} aria-hidden /><strong>{zh ? '引用来源' : 'Sources'}</strong>
          <bdi />{receipt.sources.some(s => s.changed === true) && <Updated />}<span>{receipt.sources.length}</span><ChevronDown size={14} aria-hidden /></summary>
        {receipt.sources.map((source, i) => <Source key={i} index={i} source={source} />)}
      </details>}
    </div>}
    {!running && !denied && !receipt?.done && <p className="wt-warning"><CircleAlert size={15} aria-hidden />
      {receipt?.error || (zh ? '本轮未收到完整结果，请查看子会话。' : 'No complete result for this run. Check the child sessions.')}</p>}
  </section>
}
