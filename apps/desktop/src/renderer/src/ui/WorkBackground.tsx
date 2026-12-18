import type { AgentClient } from '@ode/client'
import type { WorkBackgroundItem as Item } from '@ode/server'
import { ArrowUpRight, BookmarkCheck, CircleAlert, Clock3, Layers2, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocale } from '../i18n/react'
import { waveLabel } from '../lib/split-waves'
import './work-background.css'

type Props = { client: AgentClient; sid: string; onOpen(sessionId: string): void }

const labels = {
  running: ['执行中', 'Running'], queued: ['待发送', 'Queued'], failed: ['未完成', 'Failed'],
  waiting: ['待处理', 'Waiting'], pausing: ['将在下一步暂停', 'Pause requested'], paused: ['已暂停', 'Paused'],
  recoverable: ['可继续', 'Can resume'], approval: ['待授权', 'Approval needed'], question: ['待答复', 'Reply needed'],
  budget: ['待确认预算', 'Review budget'], investigate: ['并行调查', 'Research'], followup: ['补查', 'Follow-up'],
  review: ['交叉核验', 'Review'], delivery: ['汇总交付', 'Delivery'],
}

type Action = 'pause' | 'resume' | 'stop'

function ActivityRow({ item, sid, onOpen, change, pending }: {
  item: Item; sid: string; onOpen: Props['onOpen']; change(action: Action): void; pending: boolean
}) {
  const zh = useLocale().locale === 'zh-CN'
  const [confirm, setConfirm] = useState(false)
  const { status, attention, sessionId, control, queued, jobs, helpers, progress } = item
  const title = waveLabel(item.title) || (zh ? '会话 ' : 'Chat ') + sessionId.slice(0, 8)
  const Icon = status === 'failed' || attention ? CircleAlert : status === 'recoverable' ? BookmarkCheck
    : status === 'queued' ? Clock3 : status === 'paused' ? Pause : Layers2
  const resume = control && control.state !== 'running'
  const details = [
    sessionId === sid && (zh ? '当前会话' : 'Current chat'),
    progress?.long && (zh ? '持续执行' : 'Extended run'),
    progress?.long && (progress.recoveries === 1 ? zh ? '已自动恢复' : 'Resumed automatically'
      : progress.autoResume && (zh ? '异常恢复已开启' : 'Crash recovery enabled')),
    progress && labels[progress.stage][zh ? 0 : 1] + ' ' + progress.completed + '/' + progress.total,
    !!helpers && (zh ? helpers + ' 个助手' : 'Helpers ' + helpers),
    !!jobs && (zh ? jobs + ' 条命令' : 'Jobs ' + jobs),
    !!queued && (zh ? queued + ' 条待发送' : 'Queued ' + queued),
  ].filter(Boolean).join(' · ')
  const go = attention ? zh ? '去处理' : 'Review'
    : status === 'recoverable' ? zh ? '查看恢复选项' : 'Review recovery'
    : status === 'queued' ? zh ? '查看队列' : 'View queue'
    : zh ? '打开会话' : 'Open chat'
  return <li className="work-bg-row" data-session={sessionId} data-status={status} aria-busy={pending}>
    <span className="work-bg-icon"><Icon size={17} aria-hidden /></span>
    <div className="work-bg-info">
      <bdi title={title}>{title}</bdi>
      <div><strong>{labels[attention ?? status][zh ? 0 : 1]}</strong>{details && <span>{details}</span>}</div>
    </div>
    <div className="work-bg-actions">
      {control && (confirm ? <>
        <button type="button" disabled={pending} onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" disabled={pending} className="work-bg-stop" onClick={() => { setConfirm(false); change('stop') }}>
          {zh ? '确认停止本轮' : 'Stop this turn'}
        </button>
      </> : <>
        {(!attention || resume) && <button type="button" disabled={pending} className="work-bg-pause"
          title={zh ? '在主任务的下一步边界生效' : 'Takes effect at the next main step'}
          onClick={() => change(resume ? 'resume' : 'pause')}>
          {resume ? <Play size={13} aria-hidden /> : <Pause size={13} aria-hidden />}
          {control.state === 'requested' ? zh ? '撤销暂停' : 'Cancel pause'
            : resume ? zh ? '继续' : 'Resume' : zh ? '暂停' : 'Pause'}
        </button>}
        <button type="button" disabled={pending} className="work-bg-stop" onClick={() => setConfirm(true)}
          title={zh ? '仅停止本轮，保留待发送消息' : 'Stop this turn and keep queued messages'}>
          <Square size={12} aria-hidden />{zh ? '停止' : 'Stop'}
        </button>
      </>)}
      <button type="button" className="work-bg-open" onClick={() => onOpen(sessionId)}>{go}<ArrowUpRight size={14} aria-hidden /></button>
    </div>
  </li>
}

function Panel({ client, sid, onOpen }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const [items, setItems] = useState<Item[]>()
  const [busy, setBusy] = useState<string>()
  const [stale, setStale] = useState(false)
  const [error, setError] = useState(false)
  const [version, refresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const result = await client.workBackground(sid, signal)
        if (!signal.aborted) { setItems(result.items); setError(false) }
      } catch {
        if (!signal.aborted) { setItems(undefined); setError(true) }
      }
      if (!signal.aborted) timer = setTimeout(read, 2500)
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [client, sid, version])

  async function change(row: Item, action: Action) {
    if (busy || !row.control) return
    setBusy(row.control.id)
    setStale(false)
    try { await client.controlTurn(row.sessionId, row.control.id, action) }
    catch { setStale(true) }
    finally { setBusy(undefined); refresh(n => n + 1) }
  }

  return <section className="work-bg" aria-label={zh ? '后台任务' : 'Background tasks'}>
    <div className="work-bg-caption">
      <span>{zh ? '切换会话后任务会继续。请保持应用运行，授权和恢复在原会话处理。'
        : 'Tasks continue when you switch chats. Keep the app open. Approve or recover in the original chat.'}</span>
      <button type="button" aria-label={zh ? '刷新后台任务' : 'Refresh tasks'} onClick={() => { setStale(false); refresh(n => n + 1) }}>
        <RefreshCw size={14} aria-hidden />
      </button>
    </div>
    {stale && <p role="alert">{zh ? '操作未生效，请核对最新状态。' : 'Action did not apply. Check the latest status.'}</p>}
    {error ? <p role="alert">{zh ? '暂时无法读取后台任务，正在重试。' : 'Could not read tasks. Retrying.'}</p>
      : !items ? <p role="status">{zh ? '正在读取任务…' : 'Loading tasks…'}</p>
      : !items.length ? <div className="work-bg-empty" role="status"><Layers2 size={24} aria-hidden />
        {zh ? '这个项目暂时没有后台任务' : 'No background tasks in this project'}</div>
      : <ul>{items.map(item => <ActivityRow key={item.sessionId + '/' + (item.control?.id ?? '')}
        item={item} sid={sid} onOpen={onOpen} change={action => void change(item, action)} pending={!!busy} />)}</ul>}
  </section>
}

export function WorkBackground(props: Props) {
  return <Panel key={props.sid} {...props} />
}
