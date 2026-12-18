import { ArrowUpRight, History, RotateCcw, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SplitRetry } from '@ode/server'
import { useLocale } from '../i18n/react'
import { activeRetry } from '../lib/split-retries'
import { maskText } from '../lib/mask'
import { useSplitRetries } from './SplitRetryContext'

export type Attempt = {
  originalId: string
  toolId: string
  history: SplitRetry[]
  selected?: SplitRetry
  choose(id: string): void
}

export function AttemptPicker({ attempt }: { attempt: Attempt }) {
  const zh = useLocale().locale === 'zh-CN'
  const { history, selected, choose } = attempt
  if (!history.length) return null
  const date = (r: SplitRetry) => new Date(r.createdAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour12: false })
  return <label className="sr-attempts">
    <History size={14} aria-hidden />
    <select data-testid="split-attempts" value={selected?.id ?? ''} onChange={e => choose(e.target.value)}
      disabled={history.some(activeRetry)} aria-label={zh ? '查看任务版本' : 'View task version'}>
      {history.map((r, index) => <option key={r.id} value={r.id}>
        {index === 0 ? (zh ? '最近重试' : 'Latest retry') : (zh ? '之前重试' : 'Earlier retry')} · {date(r)}
      </option>)}
      <option value="">{zh ? '首次执行' : 'Original run'}</option>
    </select>
  </label>
}

export function RetryControls({ attempt, running, disabled, allowStart }: {
  attempt: Attempt
  running: boolean
  disabled: boolean
  allowStart: boolean
}) {
  const hub = useSplitRetries()
  const zh = useLocale().locale === 'zh-CN'
  const { selected, originalId, toolId } = attempt
  const current = selected && activeRetry(selected) ? selected : undefined
  const child = running && !selected ? hub?.liveChild(originalId) : undefined
  const [confirm, setConfirm] = useState<'retry' | 'stop'>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [requested, setRequested] = useState(false)
  const acting = useRef(false)
  const opener = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const stop = (!!current || !!child) && !requested && current?.status !== 'stopping'
  useEffect(() => {
    if (confirm === 'stop' && !stop) setConfirm(undefined)
    else if (confirm === 'retry' && !allowStart) setConfirm(undefined)
    else if (confirm) cancel.current?.focus({ preventScroll: true })
  }, [confirm, allowStart, stop])
  function close() {
    setConfirm(undefined)
    opener.current?.focus({ preventScroll: true })
  }
  const submit = async () => {
    if (acting.current || !hub || !confirm) return
    if (confirm === 'retry' && (!allowStart || disabled || hub.blockStart || hub.offline || hub.loading)) return
    if (confirm === 'stop' && !stop) return
    acting.current = true
    setConfirm(undefined)
    setBusy(true)
    setFailure('')
    try {
      if (confirm === 'retry') await hub.start(toolId, originalId)
      else {
        if (current) await hub.stop(current)
        else if (child) await hub.stopChild(originalId, child)
        setRequested(true)
      }
    } catch (e) {
      const error = e as { status?: number; code?: string; message?: string }
      if (error.status === 409) setFailure(zh ? '任务状态已变动，请刷新后再试。' : 'Task state changed. Refresh and try again.')
      else if (!error.status || error.status >= 500) setFailure(zh ? '未能确认请求结果，请先刷新任务状态。' : 'Request unconfirmed. Check the task status before retrying.')
      else setFailure(maskText(error.message || (zh ? '操作失败' : 'Request failed')))
    } finally {
      setBusy(false)
      acting.current = false
    }
  }
  if (!hub || (!stop && !allowStart && !selected && !busy && !requested && !failure)) return null
  const blocked = hub.blockStart === 'busy' ? zh ? '主会话结束本轮执行后可重试' : 'Wait for this turn to finish'
    : hub.blockStart === 'plan' ? zh ? '请先退出计划模式' : 'Leave plan mode to retry' : undefined
  const awaiting = current?.status === 'awaiting'
  return <div className="sr-actions">
    {selected?.childSessionId && <button type="button" data-testid="split-open-child" className={'split-btn' + (awaiting ? ' primary' : '')}
      onClick={() => hub.openChild(selected)}>
      {awaiting ? (zh ? '查看授权请求' : 'Review request') : (zh ? '执行记录' : 'Transcript')}<ArrowUpRight size={13} />
    </button>}
    {stop ? <button type="button" className="split-btn sr-stop" ref={opener} disabled={busy} aria-expanded={confirm === 'stop'}
      data-testid="split-stop-retry" onClick={() => confirm ? close() : setConfirm('stop')}>
      <Square size={11} />{zh ? '停止此项' : 'Stop task'}
    </button> : allowStart && <button type="button" className="split-btn" ref={opener} aria-expanded={confirm === 'retry'}
      title={blocked} disabled={!!blocked || disabled || hub.loading || hub.offline || busy} data-testid="split-rerun" onClick={() => confirm ? close() : setConfirm('retry')}>
      <RotateCcw size={13} />{zh ? '单独重试' : 'Retry task'}
    </button>}
    {requested && child && <small role="status">{zh ? '正在停止…' : 'Stopping…'}</small>}
    {busy && <small role="status">{zh ? '正在提交…' : 'Sending…'}</small>}
    {confirm && <div className="sr-confirm" role="group" onKeyDown={e => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      close()
    }}>
      <p>{confirm === 'retry'
        ? zh ? '用原任务指令，从当前分支最近一次提交重新开始。保留原分支，写入仍需遵循授权设置。'
          : 'Retry the original brief from the latest commit in a new worktree. The previous branch stays. Permission rules still apply.'
        : zh ? '只停止这一项。其他任务继续运行，已写入的改动会尝试保存到独立分支。'
          : 'Stop only this task. Other tasks continue. The agent will try to save changes on its branch.'}</p>
      <button type="button" className="split-btn" ref={cancel} onClick={close}>{zh ? '取消' : 'Cancel'}</button>
      <button type="button" data-testid={'split-confirm-' + confirm} className="split-btn primary"
        disabled={confirm === 'retry' && (!!blocked || disabled || hub.offline || hub.loading)} onClick={() => void submit()}>
        {confirm === 'retry' ? zh ? '开始重试' : 'Start retry' : zh ? '确认停止' : 'Confirm stop'}
      </button>
    </div>}
    {failure && <p role="alert" className="err">{failure}</p>}
  </div>
}
