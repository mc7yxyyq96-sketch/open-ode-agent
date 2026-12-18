import type { AgentClient, ApiError } from '@ode/client'
import type { WorkLesson } from '@ode/server'
import { ArrowUpRight, BookmarkCheck, Check, Clock3, Feather, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLocale } from '../i18n/react'
import { maskText } from '../lib/mask'
import { waveLabel } from '../lib/split-waves'
import { FoldSprite } from './FoldSprite'
import './work-lessons.css'

type Props = {
  sid: string
  client: AgentClient
  workId?: string
  onOpen(id: string, workId?: string): void
}
type Page = Awaited<ReturnType<AgentClient['workLessons']>>
type Action = 'save' | 'retire' | 'delete'
type Conflicts = NonNullable<ApiError['lessonConflicts']>
type Days = 0 | 7 | 30 | 90
type Options = { days?: Days; replace?: Pick<WorkLesson, 'id' | 'revision'>[] }

const stateText = (item: WorkLesson, zh: boolean) => item.expiredAt ? zh ? '已到期' : 'Expired'
  : item.conflicted ? zh ? '有分歧' : 'Conflicting'
  : item.status === 'active' ? zh ? '已启用' : 'Active'
  : item.status === 'retired' ? zh ? '已停用' : 'Inactive' : zh ? '待确认' : 'For review'

function Editor({ item, onOpen, apply, busy, message, reload, lifetime, overlap, dismiss }: {
  item: WorkLesson
  onOpen: Props['onOpen']
  apply(action: Action, title: string, text: string, options: Options): void
  lifetime?: true
  overlap?: Conflicts
  dismiss(keep: boolean): void
  busy: boolean
  message?: Action | 'error' | 'stale' | 'kept'
  reload(): void
}) {
  const zh = useLocale().locale === 'zh-CN'
  const [title, setTitle] = useState(maskText(item.title))
  const [text, setText] = useState(maskText(item.text))
  const [days, setDays] = useState<Days | ''>(item.expiresAt ? '' : 0)
  const [confirm, setConfirm] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (overlap) keep.current?.focus() }, [overlap])
  const active = item.status === 'active'
  const periodChanged = days !== (item.expiresAt ? '' : 0)
  const edited = title !== item.title || text !== item.text || periodChanged
  const safe = maskText(title) === title && maskText(text) === text
  const submit = (action: Action) => {
    setConfirm(false)
    apply(action, title.trim(), text.trim(), {
      ...(periodChanged && days !== '' ? { days } : {}),
      ...(overlap ? { replace: overlap.map(({ id, revision }) => ({ id, revision })) } : {}),
    })
  }
  const stale = message === 'stale'
  const disabled = busy || stale
  if (overlap) return <div className="wl-detail wl-lesson" data-testid="work-lesson-overlap">
    <div className="wl-page">
      <h3 role="alert">{zh ? '同一件事，有两种说法' : 'Check the overlap'}</h3>
      <p className="wl-intro">{zh ? '这几条经验可能重合。替换后会停用下面的已有记录，原始纠错过程保留。'
        : 'These notes may overlap. Replacing them disables the existing notes and preserves the original corrections.'}</p>
      <h4>{zh ? '这次的核对要点' : 'Your revision'}</h4>
      <div className="wl-advice wl-revision"><strong>{title}</strong><p>{text}</p></div>
      <h4>{zh ? '已有记录' : 'Existing notes'}</h4>
      {overlap.map(note => <div className="wl-advice" key={note.id}><strong>{maskText(note.title)}</strong><p>{maskText(note.text)}</p></div>)}
    </div>
    <div className="wl-actions">
      <button type="button" data-testid="work-lesson-edit" disabled={disabled} onClick={() => dismiss(false)}>{zh ? '返回修改' : 'Edit draft'}</button>
      <button type="button" ref={keep} data-testid="work-lesson-keep" disabled={disabled} onClick={() => dismiss(true)}>{zh ? '保留原记录' : 'Keep existing'}</button>
      <button type="button" className="wl-use" data-testid="work-lesson-replace" disabled={disabled} onClick={() => submit('save')}>
        {zh ? '替换并启用' : 'Replace and enable'}
      </button>
    </div>
  </div>
  return <div className="wl-detail wl-lesson" data-status={item.status}>
    <div className="wl-page">
      <div className="wl-date">
        <span className="wl-phase">{stateText(item, zh)}</span>
        <button type="button" className="wl-origin" data-testid="work-lesson-origin" disabled={busy}
          onClick={() => onOpen(item.sessionId, item.workId)}><bdi>{waveLabel(item.sourceTitle)}</bdi><ArrowUpRight size={13} /></button>
      </div>
      <h3>{zh ? '下次要留意什么？' : 'What should the team check?'}</h3>
      {item.conflicted ? <p className="wl-intro" role="alert">{zh ? '已有同主题记录，两条经验均暂停引用。确认使用这一条，或停用其中一条。'
        : 'These notes overlap. Both are paused. Choose this one or disable one note.'}</p>
        : item.expiredAt ? <p className="wl-intro" data-testid="work-lesson-expired">{zh ? '有效期已过，已清除编辑内容。这是原始纠错记录，重新确认前不会引用。'
          : 'Your edit expired and was removed. This original correction needs your approval before reuse.'}</p>
          : <p className="wl-intro">{zh ? '启用后，模型会在本项目的相关任务中参考这条经验，仍需核对原始资料。'
            : 'Once enabled, the model can use this note on related tasks here. Sources must still be checked.'}</p>}
      <label className="wl-field">{zh ? '经验标题' : 'Title'}
        <input type="text" autoComplete="off" disabled={disabled} maxLength={80} data-testid="work-lesson-title" value={title}
          onChange={e => { setTitle(e.target.value); setConfirm(false) }} />
      </label>
      <label className="wl-field">{zh ? '核对要点' : 'What to check'}
        <textarea data-testid="work-lesson-text" rows={3} maxLength={400} value={text} disabled={disabled}
          onChange={e => { setText(e.target.value); setConfirm(false) }} />
        <small>{text.length} / 400</small>
      </label>
      {lifetime && <div className="wl-lifetime">
        <label><Clock3 size={14} />{zh ? '有效期' : 'Duration'}
          <select value={days} disabled={disabled} data-testid="work-lesson-lifetime"
            onChange={event => { setDays(event.target.value === '' ? '' : Number(event.target.value) as Days); setConfirm(false) }}>
            {item.expiresAt && <option value="">{zh ? '保留原期限' : 'Keep deadline'}</option>}
            <option value="0">{zh ? '长期' : 'No expiry'}</option>
            {[7, 30, 90].map(day => <option key={day} value={day}>{day}{zh ? ' 天' : ' days'}</option>)}
          </select>
        </label>
        {days === '' && item.expiresAt ? <time dateTime={item.expiresAt} data-testid="work-lesson-deadline">
          {new Date(item.expiresAt).toLocaleString(zh ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' })}
        </time> : days !== 0 && <small>{zh ? '到期停止引用，并清除编辑内容' : 'On expiry, stop using and remove the edit'}</small>}
      </div>}
      {!safe && <p role="alert">{zh ? '请移除密钥和敏感信息。' : 'Remove secrets and sensitive details.'}</p>}
      {stale ? <p role="alert">{zh ? '记录已变化，请重新读取后核对。' : 'This note changed. Reload it before editing.'}
        <button type="button" onClick={reload}><RefreshCw size={13} />{zh ? '重新读取' : 'Reload'}</button></p>
        : message === 'error' && <p role="alert">{zh ? '操作失败，请检查内容和记忆权限后重试。' : 'Could not save. Check the note and memory settings, then try again.'}</p>}
    </div>
    <div className="wl-actions">
      {confirm ? <>
        <small>{zh ? '删除编辑内容并停止引用？原始纠错记录会保留。' : 'Delete your edits and stop using this note? The original correction stays.'}</small>
        <button type="button" onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" className="wl-remove" data-testid="work-lesson-confirm-delete" disabled={disabled}
          onClick={() => submit('delete')}>{zh ? '确认删除' : 'Delete edits'}</button>
      </> : <>
        <small role="status" data-testid={message && !edited && !busy && !stale && message !== 'error' ? 'work-lesson-saved' : undefined}>
          {busy ? zh ? '正在更新…' : 'Updating…'
            : !edited && message === 'save' ? zh ? '已保存并启用' : 'Saved and enabled'
            : !edited && message === 'retire' ? zh ? '已停止引用' : 'No longer in use'
            : !edited && message === 'delete' ? zh ? '已恢复原始记录' : 'Original restored'
            : !edited && message === 'kept' ? zh ? '已保留原记录' : 'Existing note kept'
            : active ? zh ? '可随时停用' : 'Disable at any time'
            : zh ? '确认前不会引用' : 'Used only after approval'}
        </small>
        {item.status !== 'candidate' && <button type="button" aria-label={zh ? '删除经验' : 'Delete lesson'}
          disabled={disabled} data-testid="work-lesson-delete" onClick={() => setConfirm(true)}><Trash2 size={15} /></button>}
        {active && <button type="button" data-testid="work-lesson-retire" disabled={disabled}
          onClick={() => submit('retire')}>{zh ? '停用' : 'Disable'}</button>}
        <button type="button" disabled={disabled || !safe || !title.trim() || !text.trim() || (active && !edited && !item.conflicted)}
          className="wl-use" data-testid="work-lesson-save" onClick={() => submit('save')}>
          <Check size={14} />{item.conflicted ? zh ? '核对分歧' : 'Resolve overlap' : active ? zh ? '保存修改' : 'Save changes' : zh ? '确认并启用' : 'Enable lesson'}
        </button>
      </>}
    </div>
  </div>
}

export function WorkLessons({ sid, client, workId, onOpen }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const [page, setPage] = useState<Page | null>()
  const [selection, setSelection] = useState('')
  const [generation, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Action | 'error' | 'stale' | 'kept'>()
  const [overlap, setOverlap] = useState<Conflicts>()
  const [reset, setReset] = useState(0)
  const nonce = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setPage(undefined)
    setMessage(undefined)
    setOverlap(undefined)
    setBusy(false)
    void client.workLessons(sid, signal).then(data => {
      if (signal.aborted) return
      setPage(data)
      const match = data.enabled && workId && data.items.find(row => row.workId === workId && row.sessionId === sid)
      setSelection(match ? match.id : workId ? '' : data.items[0]?.id ?? '')
    }).catch(() => { if (!signal.aborted) setPage(null) })
    return () => { controller.abort(); nonce.current++ }
  }, [client, sid, workId, generation])
  const items = page?.enabled ? page.items : []
  const selected = items.find(item => item.id === selection)
  useEffect(() => {
    if (!page?.enabled || busy) return
    const deadline = page.items.reduce((first, row) => row.expiresAt ? Math.min(first, Date.parse(row.expiresAt)) : first, Infinity)
    if (!Number.isFinite(deadline)) return
    // Wake for expiration even if the library panel remains open. Long
    // deadlines exceed the browser's timer limit, so check at least daily.
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    function wake() {
      const next = deadline - Date.now()
      if (next > 0) {
        timer = setTimeout(wake, Math.min(next + 50, 86_400_000))
        return
      }
      // Keep unexpired drafts mounted when another note expires.
      void client.workLessons(sid, signal).then(fresh => {
        if (signal.aborted) return
        setOverlap(undefined)
        setMessage(undefined)
        setPage(fresh)
      }).catch(() => { if (!signal.aborted) setPage(null) })
    }
    timer = setTimeout(wake, Math.max(1000, Math.min(deadline - Date.now() + 50, 86_400_000)))
    return () => { controller.abort(); clearTimeout(timer) }
  }, [page, busy, client, sid])
  function choose(item: WorkLesson) {
    if (busy || item === selected) return
    setSelection(item.id)
    setMessage(undefined)
    setOverlap(undefined)
  }
  function dismiss(keep: boolean) {
    setOverlap(undefined)
    if (keep) {
      setReset(n => n + 1)
      setMessage('kept')
    }
  }
  async function apply(action: Action, title: string, text: string, options: Options) {
    if (busy || !selected) return
    const current = ++nonce.current
    const { id, revision } = selected
    setBusy(true)
    try {
      const data = await client.saveWorkLesson(sid, action === 'save' ? { id, revision, action, title, text, ...options } : { id, revision, action })
      if (nonce.current !== current) return
      setOverlap(undefined)
      setPage(data)
      setMessage(action)
    } catch (e) {
      if (nonce.current !== current) return
      const error = e as ApiError
      if (error?.code === 'lesson_overlap' && error.lessonConflicts?.length) {
        setMessage(undefined)
        setOverlap(error.lessonConflicts)
      } else {
        setOverlap(undefined)
        setMessage(error?.status === 409 ? 'stale' : 'error')
      }
    } finally { if (nonce.current === current) setBusy(false) }
  }
  const refresh = () => reload(n => n + 1)
  return <div className="wl-grid wl-lessons" data-testid="work-lessons">
    <div className="wl-index">
      <div className="wl-count">{zh ? '本项目 · ' + items.length + ' 条经验' : 'Project lessons · ' + items.length}</div>
      <div className="wl-list">
        {items.map((item, i) => <button type="button" data-testid="work-lesson-item" key={item.id} aria-pressed={selected === item}
          disabled={busy} data-status={item.conflicted ? 'conflict' : item.status} onClick={() => choose(item)}
          onKeyDown={e => {
            if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
            e.preventDefault()
            const next = e.key === 'ArrowDown' || e.key === 'ArrowRight'
            const target = items[i + (next ? 1 : -1)]
            if (target) {
              const sibling = next ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling
              if (sibling instanceof HTMLElement) sibling.focus()
              choose(target)
            }
          }}>
          <bdi>{waveLabel(item.title)}</bdi>
          <span>{item.status === 'active' ? <BookmarkCheck size={14} /> : <Feather size={13} />}{stateText(item, zh)}</span>
        </button>)}
      </div>
    </div>
    {selected ? <Editor key={selected.id + ':' + selected.revision + reset} item={selected} busy={busy} apply={apply} message={message}
      lifetime={page?.lifetime} overlap={overlap} dismiss={dismiss} onOpen={onOpen} reload={refresh} /> :
      <div role="status" className="wl-empty">
        <FoldSprite size={80} active={page === undefined} />
        {page === undefined ? zh ? '正在查找纠错经验…' : 'Looking for lessons…'
          : page === null ? zh ? '无法读取经验。' : 'Could not load lessons.'
          : !page.enabled ? zh ? '请开启记忆、过往对话和经验学习。' : 'Enable memory, past chats and experience learning.'
          : workId ? zh ? '这次纠错记录不可用，请检查记忆与历史设置。' : 'This correction is unavailable. Check your memory and history settings.'
          : zh ? '综合任务完成纠错和复核后，你可以在这里确认要保留的核对要点。'
            : 'After the team corrects a result and verifies it, choose what to remember here.'}
        {page === null && <button type="button" onClick={refresh}><RefreshCw size={14} />{zh ? '重试' : 'Retry'}</button>}
      </div>}
  </div>
}
