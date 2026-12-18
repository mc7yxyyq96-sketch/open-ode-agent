import type { LiveView } from '@ode/core'
import { CircleDot, Play, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLocale } from '../i18n/react'
import { advance, identify, maxClicks, replay, type Command, type Journey, type Replay } from '../lib/live-trace'
import { maskOutput } from '../lib/mask'
import './live-trace.css'

type Props = { view?: LiveView; send(action: Command, digest?: string): void; busy: boolean; paused: boolean }
type Recording = { stage: 'reset' | 'click' | 'pick'; digest: string; clicks: Journey['clicks'] }

// Browser replies are serialized, but React may batch multiple replies into
// a single render. Advance the state before dispatching the next command.
function useStep<T>() {
  const [value, display] = useState<T>()
  const ref = useRef<T | undefined>(undefined)
  const update = (next: T | undefined) => {
    ref.current = next
    display(next)
  }
  return [value, update, ref] as const
}

export function useLiveTrace({ view, send, paused }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const [record, setRecord, recordRef] = useStep<Recording>()
  const [saved, save, savedRef] = useStep<Journey>()
  const [run, setRun, runRef] = useStep<Replay>()
  const [armed, arm, armedRef] = useStep<string>()
  const [message, setMessage] = useState('')
  const capture = record?.stage === 'pick' || (run?.command !== 'refresh' && run?.command?.kind === 'pick')
  const locked = record?.stage === 'reset' || !!run?.command
  const stop = () => {
    arm(undefined)
    setRecord(undefined)
    setRun(undefined)
    save(undefined)
    setMessage('')
  }
  useEffect(() => {
    if (!locked) return
    const timer = setTimeout(() => {
      const pending = runRef.current
      if (pending?.command !== run?.command || (!pending?.command && recordRef.current?.stage !== 'reset')) return
      setRecord(undefined)
      if (pending?.command) setRun({ ...pending, outcome: 'timeout', command: undefined })
      setMessage(zh ? '等待预览超时' : 'Preview timed out')
    }, 12000)
    return () => clearTimeout(timer)
  }, [locked, run?.command, zh])
  function onView(next: LiveView, action?: Command) {
    const run = runRef.current
    const record = recordRef.current
    const armed = armedRef.current
    const saved = savedRef.current
    if (run?.command) {
      const step = advance(run, next, action)
      if (step !== run) {
        setRun(step)
        if (step.command) send(step.command, next.digest)
      }
      return
    }
    if (run && run.digest !== next.digest) setRun(undefined)
    // Explicitly armed for one update. No scheduled retries, no text entry,
    // and no persisted actions when the panel or session closes.
    if (armed && next.digest !== armed && saved && !paused && !action) {
      arm(undefined)
      if (saved.entry === next.entry && saved.width === next.width && saved.height === next.height && saved.expected.trim()) {
        setRun(replay(saved, next))
        setMessage('')
        send('refresh', next.digest)
      }
      return
    }
    if (!record) return
    const discard = (why: string) => { setMessage(why); setRecord(undefined) }
    if (next.digest !== record.digest) return discard(zh ? '版本已变，请重新记录' : 'Version changed. Record again.')
    if (!action) return
    if (record.stage === 'reset') {
      if (action === 'refresh') setRecord({ ...record, stage: 'click' })
      return
    }
    if (action === 'refresh' || action.kind === 'type' || action.kind === 'key') {
      return discard(zh ? '仅记录点击，已停止' : 'Only clicks can be recorded')
    }
    if (action.kind === 'scroll') return
    const step = identify(next.target)
    if (record.stage === 'pick' && action.kind === 'pick') {
      const label = maskOutput(next.target?.label ?? '').trim()
      if (!step || !label || label !== next.target?.label.trim()) {
        setMessage(zh ? '请选择带文字的控件' : 'Choose a text label')
        return
      }
      save({ clicks: record.clicks, check: step, expected: label, entry: next.entry, width: next.width, height: next.height })
      setRecord(undefined)
      setMessage('')
    } else if (action.kind === 'click') {
      if (!step || record.clicks.length >= maxClicks) return discard(zh ? '无法记录这一步，请重试' : 'Cannot record this click')
      setRecord({ ...record, clicks: [...record.clicks, step] })
    }
  }
  const result = run?.outcome
  const status = result === 'pass' ? zh ? '核对通过' : 'Matched'
    : result === 'different' ? (zh ? '实际为 ' : 'Found ') + (run?.actual || '—')
    : result === 'changed' ? zh ? '版本已变' : 'Version changed'
    : result === 'missing' ? zh ? '控件缺失或被遮挡' : 'Missing or covered'
    : result === 'error' ? zh ? '页面运行异常' : 'Page error'
    : run?.command ? (zh ? '正在核对 ' : 'Checking ') + run.cursor + '/' + run.path.clicks.length
    : message
  const panel = !view || (paused && !locked) ? null : <div className="lt-panel">
    {!record && !saved && <button type="button" data-testid="trace-start" onClick={() => {
      setRecord({ stage: 'reset', clicks: [], digest: view.digest }); setMessage(''); send('refresh')
    }} title={zh ? '刷新后记录点击路径，选择一处文字核对结果' : 'Reload, record clicks and check a label'}>
      <CircleDot size={14}/>{zh ? '记录点击路径' : 'Record clicks'}</button>}
    {record && <span role="status">{record.stage === 'reset' ? zh ? '重载中…' : 'Reloading…'
      : record.stage === 'pick' ? zh ? '点选要核对的文字' : 'Pick a label to check'
      : (zh ? '已记录 ' : 'Recorded ') + record.clicks.length + '/' + maxClicks}</span>}
    {record?.stage === 'click' && <button type="button" data-testid="trace-expect" onClick={() => setRecord({ ...record, stage: 'pick' })}>
      {zh ? '选取核对结果' : 'Set expectation'}</button>}
    {saved && <>
      <input aria-label={zh ? '预期文字' : 'Expected label'} value={saved.expected} maxLength={128} disabled={locked}
        data-testid="trace-expected" title={saved.check.selector} onChange={e => { save({ ...saved, expected: e.target.value }); setRun(undefined); arm(undefined) }} />
      <button type="button" data-testid="trace-run" disabled={locked || !saved.expected.trim()} onClick={() => {
        arm(undefined)
        const first = replay(saved, view)
        setRun(first); setMessage(''); send('refresh', view.digest)
      }}><Play size={13}/>{zh ? '回放核对' : 'Replay'}</button>
      <label title={zh ? '下次文件更新时自动重载并回放一次' : 'Reload and replay once on the next file update'}>
        <input type="checkbox" data-testid="trace-auto" disabled={locked || !saved.expected.trim()} checked={!!armed}
          onChange={e => arm(e.currentTarget.checked ? view.digest : undefined)} />
        {zh ? '更新后复测' : 'On next update'}
      </label>
    </>}
    {status && <bdi role="status" title={status} data-testid="trace-status" data-result={result}>{status}</bdi>}
    {(saved || record) && <button type="button" data-testid="trace-clear" onClick={stop}
      aria-label={zh ? '清除路径' : 'Clear clicks'}><X size={14}/></button>}
  </div>
  const spec = saved?.expected.trim() && !locked ? {
    entry: saved.entry, clicks: saved.clicks.map(step => step.selector),
    expect: { selector: saved.check.selector, text: saved.expected.trim() },
  } : undefined
  return { onView, locked, capture, panel, spec }
}
