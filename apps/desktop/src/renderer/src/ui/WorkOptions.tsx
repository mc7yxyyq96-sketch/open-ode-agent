import type { AgentClient } from '@ode/client'
import type { WorkHistoryItem } from '@ode/server'
import { ArrowUpRight, Check, ChevronDown, FoldVertical, Globe2, History, MessagesSquare, TimerReset, X, Zap } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useLocale } from '../i18n/react'
import { waveLabel } from '../lib/split-waves'

export type WorkOptionsProps = {
  client: AgentClient
  locked?: boolean
  mode?: { choice?: 'quick' | 'council'; onChange(choice?: 'quick' | 'council'): void }
  resume?: { title: string; checked: boolean; onChange(checked: boolean): void }
  long?: { checked: boolean; manual?: boolean; onChange(checked: boolean): void }
  research?: { checked: boolean; onChange(checked: boolean): void }
  history?: { sid: string; selected?: { id: string; title: string }; onChange(result?: { id: string; title: string }): void }
}

type Project = NonNullable<WorkOptionsProps['history']>

function updated(value: string, zh: boolean) {
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d.toLocaleString(zh ? 'zh-CN' : 'en', {
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : ''
}

/** Load summaries only while explicitly browsing. The service checks the
 * originating conversation and the selected result again on send. */
function Picker({ client, history, close }: { client: AgentClient; history: Project; close(): void }) {
  const zh = useLocale().locale === 'zh-CN'
  const { sid } = history
  const [items, setItems] = useState<WorkHistoryItem[] | null>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setItems(undefined)
    async function load() {
      try {
        const rows = (await client.workHistory(sid)).items
        if (active) setItems(rows.filter(item => !!item?.id && !!waveLabel(item.title)).slice(0, 10))
      } catch { if (active) setItems(null) }
    }
    void load()
    return () => { active = false }
  }, [client, sid, attempt])
  return <>
    <div className="fd-history-head">
      <strong>{zh ? '同一文件夹 · 其他会话' : 'Other chats in this folder'}</strong>
      <button type="button" onClick={close} aria-label={zh ? '关闭成果列表' : 'Close history'}><X size={14} aria-hidden /></button>
    </div>
    {items === undefined ? <p role="status">{zh ? '正在查找成果…' : 'Loading results…'}</p>
      : items === null ? <p role="status">{zh ? '无法读取历史成果。' : 'Could not load prior work.'}
        <button type="button" onClick={() => setAttempt(n => n + 1)}>{zh ? '重试' : 'Retry'}</button></p>
      : !items.length ? <p role="status">{zh ? '这个文件夹还没有其他会话的可用成果。' : 'No eligible results from other chats in this folder.'}</p>
      : <>
        <div className="fd-history-list">
          {items.map(item => {
            const title = waveLabel(item.title)
            const selected = item.id === history.selected?.id
            return <button key={item.id} type="button" data-testid="work-history-item" aria-pressed={selected}
              onClick={() => { history.onChange({ id: item.id, title }); close() }}>
              <bdi>{title}</bdi><time>{updated(item.updatedAt, zh)}</time>
              {selected ? <Check size={14} aria-hidden /> : <ArrowUpRight size={14} aria-hidden />}
              <small>{waveLabel(item.summary)}</small>
            </button>
          })}
        </div>
        <p>{zh ? '只带入选中成果的摘要与来源记录。本次会重新核对资料。' : 'Only the selected summary and source references are shared. Inputs will be checked again.'}</p>
      </>}
  </>
}

export function WorkOptions({ client, resume, history, research, long, mode, locked }: WorkOptionsProps) {
  const zh = useLocale().locale === 'zh-CN'
  const [view, setView] = useState<{ client: AgentClient; sid: string }>()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const open = !!history && !locked && view?.client === client && view.sid === history.sid
  const close = () => {
    setView(undefined)
    trigger.current?.focus()
  }
  useEffect(() => {
    if (!open) { setView(undefined); return }
    const outside = (e: Event) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target) && !trigger.current?.contains(e.target)) setView(undefined)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  if (!mode && !history && !research && !resume && !long) return null
  const modes = [['quick', zh ? '速查' : 'Quick', Zap], [undefined, zh ? '标准' : 'Standard', FoldVertical],
    ['council', zh ? '会审' : 'Council', MessagesSquare]] as const
  return <div className="fd-options">
    {mode && <div className="fd-modes" role="group" aria-label={zh ? '执行方式' : 'Run mode'}>
      {modes.map(([name, label, Icon]) => <button key={name ?? 'standard'} type="button"
        disabled={locked} data-testid={'work-mode-' + (name ?? 'standard')} aria-pressed={mode.choice === name}
        onClick={() => mode.onChange(name)}>
        <Icon size={13} aria-hidden />{label}
      </button>)}
    </div>}
    {mode?.choice === 'quick' && <span className="fd-quick-limit">{zh ? '仅读取本次材料' : 'Current input only'}</span>}
    {long && <label className="fd-resume" title={zh ? '仅对本次任务生效，可执行多轮补查。' : 'Follow up across multiple rounds for this task only.'}>
      <input type="checkbox" data-testid="work-long" disabled={locked} checked={long.checked}
        onChange={e => long.onChange(e.currentTarget.checked)} />
      <TimerReset size={13} aria-hidden /><span>{zh ? '持续执行' : 'Extended run'}</span>
    </label>}
    {research && <label className="fd-resume">
      <input type="checkbox" data-testid="work-research" disabled={locked} checked={research.checked}
        onChange={e => research.onChange(e.currentTarget.checked)} />
      <Globe2 size={13} aria-hidden /><span>{zh ? '自主检索' : 'Web research'}</span>
    </label>}
    {resume && !history?.selected && <label className="fd-resume">
      <input type="checkbox" data-testid="work-resume" disabled={locked} checked={resume.checked}
        onChange={e => resume.onChange(e.currentTarget.checked)} />
      <span>{zh ? '沿用上次成果' : 'Reuse prior work'}</span>
      <bdi title={resume.title}>{resume.title}</bdi>
    </label>}
    {history && <>
      {history.selected && <div className="fd-selected" data-testid="work-history-selected">
        <bdi title={history.selected.title}>{history.selected.title}</bdi>
        <button type="button" disabled={locked} aria-label={zh ? '移除历史成果' : 'Remove prior result'} data-testid="work-history-clear"
          onClick={() => history.onChange()}><X size={13} aria-hidden /></button>
      </div>}
      <button className="fd-history" type="button" ref={trigger} disabled={locked} data-testid="work-history"
        aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => setView(open ? undefined : { sid: history.sid, client })}>
        <History size={14} aria-hidden />
        {history.selected ? zh ? '更换成果' : 'Change result' : zh ? '其他会话成果' : 'Other chats'}
        <ChevronDown size={13} aria-hidden />
      </button>
      {open && <div ref={panel} role="group" aria-label={zh ? '同一文件夹的成果' : 'Results in this folder'} id={id} className="fd-history-panel">
        <Picker client={client} history={history} close={close} />
      </div>}
    </>}
  </div>
}
