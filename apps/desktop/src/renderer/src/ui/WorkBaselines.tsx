import type { AgentClient, ChatItem } from '@ode/client'
import type { BaselineSample, WorkBaseline, WorkBaselinePage } from '@ode/core'
import { ArrowUpRight, Bookmark, BookmarkCheck, Check, RefreshCw, Table2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLocale } from '../i18n/react'
import { restricted } from '../lib/fold-inspector'
import { maskText } from '../lib/mask'
import { teamOutput } from '../lib/split-retries'
import { waveLabel } from '../lib/split-waves'
import { calculationLabel } from '../lib/work-team'
import { FoldSprite } from './FoldSprite'
import './work-baselines.css'

type Props = {
  sid: string; client: AgentClient; workId?: string; items?: ChatItem[]
  onOpen(id: string, workId?: string): void
}

function metric(row: WorkBaseline, zh: boolean) {
  if (row.operation === 'count' && !row.value) return zh ? '记录数' : 'Row count'
  return calculationLabel(row.operation + '(' + row.value + ')', zh, undefined, true).title
}

// Listing metadata should not load other chats' quantities. A preview is
// possible only when this exact result is already in the open transcript.
function localRows({ items, sid }: Props, row: WorkBaseline): BaselineSample['values'] | undefined {
  if (row.sessionId !== sid || !items) return
  const call = items.find(it => it.kind === 'tool' && it.id === row.workId)
  if (call?.kind !== 'tool' || call.name !== 'WorkTeam' || restricted(call) || call.status !== 'done' || call.isError) return
  const receipt = teamOutput(call.output)
  if (receipt?.workId !== row.workId || receipt.sessionId !== sid || receipt.status !== 'done' || receipt.privateWork || receipt.lessonsOff) return
  const sample: BaselineSample | undefined = receipt.samples?.[row.sampleIndex]
  if (!sample || sample.digest !== row.digest || sample.path !== row.path || sample.sheet !== row.sheet ||
      sample.groupBy !== row.groupBy || sample.operation !== row.operation || sample.value !== row.value) return
  const rows = sample.values
  if (Array.isArray(rows) && rows.length === row.groups && rows.every(pair => Array.isArray(pair) &&
    typeof pair[0] === 'string' && (typeof pair[1] === 'string' || Number.isFinite(pair[1])))) return rows
}

function date(raw: string, zh: boolean) {
  const when = new Date(raw)
  return Number.isFinite(+when) ? when.toLocaleString(zh ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' }) : ''
}

export function WorkBaselines(props: Props) {
  const { sid, client, workId, onOpen } = props
  const zh = useLocale().locale === 'zh-CN'
  const [page, setPage] = useState<WorkBaselinePage | null>()
  const [selection, setSelection] = useState('')
  const [stage, setStage] = useState<'confirm' | 'saving' | 'saved' | 'deleted' | 'error'>()
  const [generation, reload] = useState(0)
  const nonce = useRef(0)
  const current = useRef<HTMLButtonElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setPage(undefined)
    setStage(undefined)
    void client.workBaselines(sid, signal).then(data => {
      if (signal.aborted) return
      const match = data.enabled && workId && data.items.find(item => item.sessionId === sid && item.workId === workId)
      setSelection(match ? match.id : workId ? '' : data.items[0]?.id ?? '')
      setPage(data)
    }).catch(() => { if (!signal.aborted) setPage(null) })
    return () => { controller.abort(); nonce.current++ }
  }, [client, generation, sid, workId])
  const items = page?.enabled ? page.items : []
  const selected = items.find(item => item.id === selection)
  const active = selected?.status === 'active'
  const replacing = selected && !active && items.find(item => item.path === selected.path && item.status === 'active')
  const rows = selected && localRows(props, selected)
  const busy = stage === 'saving'
  useEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [selected])
  useEffect(() => { if (stage === 'confirm') dismiss.current?.focus() }, [stage])
  async function apply() {
    if (!selected || stage !== 'confirm') return
    const { id, revision } = selected
    const ticket = ++nonce.current
    setStage('saving')
    try {
      const response = await client.saveWorkBaseline(sid, active ? { action: 'delete', id, revision }
        : { action: 'save', id, revision, ...(replacing && { replace: { id: replacing.id, revision: replacing.revision } }) })
      if (ticket !== nonce.current) return
      setPage(response)
      setStage(active ? 'deleted' : 'saved')
    } catch { if (ticket === nonce.current) setStage('error') }
  }
  const refresh = () => reload(n => n + 1)
  return <div className="wl-grid wl-lessons wb-panel" data-testid="work-baselines">
    <div className="wl-index">
      <div className="wl-count">{zh ? '本项目 · 已启用 ' : 'Active in this project · '}{items.filter(i => i.status === 'active').length}</div>
      <div className="wl-list">
        {items.map((item, i) => <button type="button" data-testid="work-baseline-item" data-status={item.status} key={item.id}
          aria-pressed={item === selected} ref={item === selected ? current : undefined} disabled={busy}
          onClick={() => { setSelection(item.id); setStage(undefined) }} onKeyDown={e => {
            if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
            e.preventDefault()
            const next = e.key === 'ArrowDown' || e.key === 'ArrowRight'
            const target = items[i + (next ? 1 : -1)]
            if (target) {
              const sibling = next ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling
              if (sibling instanceof HTMLElement) sibling.focus()
              setSelection(target.id)
              setStage(undefined)
            }
          }}>
          <bdi>{waveLabel(item.sourceTitle)}</bdi>
          <span>{item.status === 'active' ? <><BookmarkCheck size={13} />{zh ? '已启用' : 'Active'}</> : <Table2 size={13} />}
            <b>{metric(item, zh)}</b>
          </span>
          <small>{date(item.updatedAt, zh)}</small>
        </button>)}
      </div>
    </div>
    {selected ? <section className="wl-detail wl-lesson" key={selected.id} data-status={selected.status}>
      <div className="wl-page">
        <div className="wl-date">
          <span className="wl-phase">{active ? zh ? '项目基线' : 'Active baseline' : zh ? '候选基线' : 'Candidate'}</span>
          <button type="button" className="wl-origin" data-testid="work-baseline-origin" disabled={busy}
            onClick={() => onOpen(selected.sessionId, selected.workId)}>
            <bdi>{waveLabel(selected.sourceTitle)}</bdi><ArrowUpRight size={13} aria-hidden />
          </button>
        </div>
        <h3><bdi>{metric(selected, zh)}</bdi></h3>
        <div className="wb-file"><Table2 size={14} aria-hidden />
          <bdi>{[maskText(selected.path), waveLabel(selected.sheet)].filter(Boolean).join(' · ')}</bdi>
          <small title={'SHA-256 · ' + selected.digest}>{selected.digest.slice(0, 8)}</small>
        </div>
        <p className="wl-intro">{zh
          ? '启用后，在本项目的综合任务里，用引号或空格标明文件的相对路径。助手会按相同口径对比，发现变化时复算。'
          : 'Once enabled, quote this exact relative path in a general task here to compare the same measure. Changes trigger a second calculation.'}</p>
        <h4>{zh ? '按 ' + waveLabel(selected.groupBy) + ' 分组 · 共 ' + selected.groups + ' 组'
          : 'Grouped by ' + waveLabel(selected.groupBy) + ' · ' + selected.groups}</h4>
        {rows ? <table className="wb-rows" data-testid="work-baseline-preview" aria-label={metric(selected, zh)}>
          <tbody>{rows.map(([group, value], index) => <tr key={index}>
            <th scope="row"><bdi>{maskText(group)}</bdi></th><td>{maskText(String(value))}</td>
          </tr>)}</tbody>
        </table> : <button type="button" className="wb-link" disabled={busy} onClick={() => onOpen(selected.sessionId, selected.workId)}>
          {zh ? '打开原会话核对数据' : 'Check values in the original chat'}<ArrowUpRight size={13} />
        </button>}
      </div>
      <div className="wl-actions">
        {stage === 'error' ? <>
          <small role="alert">{zh ? '记录或权限可能已变化。请重新读取后确认。' : 'Access or records may have changed. Reload before confirming.'}</small>
          <button type="button" data-testid="work-baseline-reload" onClick={refresh}><RefreshCw size={14} />{zh ? '重新读取' : 'Reload'}</button>
        </> : stage === 'confirm' || busy ? <>
          <small role="status">{active ? zh ? '停止与这份基线对比？原任务记录保留。' : 'Stop comparing against this baseline? The original result stays.'
            : replacing ? (zh ? '将替换当前基线 · ' : 'This replaces the active baseline · ') + waveLabel(replacing.sourceTitle) + ' · ' + metric(replacing, zh) + ' · ' + replacing.digest.slice(0, 8)
            : zh ? '允许本项目的其他会话使用这组数据做对比？' : 'Allow other chats in this project to compare against these values?'}</small>
          <button ref={dismiss} type="button" disabled={busy} onClick={() => setStage(undefined)}>{zh ? '取消' : 'Cancel'}</button>
          <button type="button" className={active ? 'wl-remove' : 'wl-use'} disabled={busy} data-testid="work-baseline-confirm" onClick={() => void apply()}>
            {busy ? zh ? '更新中…' : 'Updating…' : active ? zh ? '确认移除' : 'Remove' : replacing ? zh ? '确认替换' : 'Replace' : zh ? '确认启用' : 'Enable'}
          </button>
        </> : <>
          <small role="status" data-testid={stage === 'saved' ? 'work-baseline-saved' : stage === 'deleted' ? 'work-baseline-deleted' : undefined}>
            {stage === 'saved' ? <><Check size={14} />{zh ? '已设为项目基线' : 'Project baseline enabled'}</>
              : stage === 'deleted' ? zh ? '已移除，后续任务停止对比' : 'Removed from future comparisons'
              : active ? zh ? '可随时移除' : 'Remove at any time'
              : replacing ? zh ? '该文件已有一份基线' : 'This file already has a baseline'
              : zh ? '仅此项目可用' : 'Only in this project'}
          </small>
          {active ? <button type="button" className="wl-remove" data-testid="work-baseline-forget" onClick={() => setStage('confirm')}>
            {zh ? '移除基线' : 'Remove baseline'}</button>
            : <button type="button" className="wl-use" data-testid="work-baseline-save" onClick={() => setStage('confirm')}>
              <Bookmark size={14} />{replacing ? zh ? '替换基线' : 'Replace baseline' : zh ? '设为基线' : 'Set as baseline'}
            </button>}
        </>}
      </div>
    </section> : <div className="wl-empty" role="status">
      <FoldSprite size={80} active={page === undefined} />
      {page === undefined ? zh ? '正在读取基线…' : 'Loading baselines…'
        : page === null ? zh ? '无法读取基线。' : 'Could not load baselines.'
        : !page.enabled ? zh ? '请检查记忆、过往对话和经验学习设置。' : 'Check memory, past chats and experience learning.'
        : workId ? zh ? '这次结果不可用，请检查记忆权限。' : 'This result is unavailable. Check memory settings.'
        : zh ? '综合任务复核本地表格后，可将未经筛选、完整且不超过 20 组的汇总设为基线。'
          : 'Choose a verified, unfiltered local table aggregate with up to 20 complete groups.'}
      {page === null && <button type="button" onClick={refresh}><RefreshCw size={14} />{zh ? '重试' : 'Retry'}</button>}
    </div>}
  </div>
}
