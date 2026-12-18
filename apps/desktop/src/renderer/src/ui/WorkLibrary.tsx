import type { AgentClient, ChatItem } from '@ode/client'
import type { WorkLibraryItem } from '@ode/server'
import { ArrowUpRight, ArrowUpLeft, BookMarked, ChevronLeft, ChevronRight, Copy, FileText, FolderOpen, Globe2, LibraryBig, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from '../i18n/react'
import { fmtSize } from '../lib/file-refs'
import { maskText } from '../lib/mask'
import { waveLabel } from '../lib/split-waves'
import { workFile, workPath, workUrl, type WorkFile } from '../lib/work-team'
import { FoldSprite } from './FoldSprite'
import { WorkBaselines } from './WorkBaselines'
import { WorkLessons } from './WorkLessons'
import { WorkPreviewButton } from './WorkPreview'
import { WorkBackground } from './WorkBackground'
import './work-library.css'

type Props = {
  sid: string
  client: AgentClient
  cwd: string
  items?: ChatItem[]
  preview?: boolean
  baselines?: boolean
  baselineWork?: string
  lessons?: boolean
  lessonWork?: string
  canReuse: boolean
  onReuse(result: { id: string; title: string }): void
  onClose(): void
  onOpen(id: string, workId?: string): void
}
type Scope = Pick<Props, 'client' | 'cwd' | 'sid' | 'preview'>
type Page = Awaited<ReturnType<AgentClient['workLibrary']>>

const pageSize = 20
const heading = (zh: boolean) => zh ? '成果工作台' : 'Work library'

export function WorkLibraryButton({ onClick }: { onClick(): void }) {
  const label = heading(useLocale().locale === 'zh-CN')
  return <button className="icon-btn" type="button" data-testid="work-library-open" aria-haspopup="dialog"
    title={label} aria-label={label} onClick={onClick}><LibraryBig size={16} /></button>
}

/** The transcript mounts after navigation. Only address an exact WorkTeam
 * receipt, never a matching string elsewhere in the conversation. */
export function revealWork(id: string) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const card = Array.from(document.querySelectorAll<HTMLElement>('.main .work-team[data-tool-id]')).find(el => el.dataset.toolId === id)
    if (!card) return
    card.tabIndex = -1
    card.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'center' })
    card.classList.add('find-flash')
    setTimeout(() => card.classList.remove('find-flash'), 1400)
  }))
}

function date(value: string, zh: boolean) {
  const d = new Date(value)
  return Number.isNaN(+d) ? '' : d.toLocaleString(zh ? 'zh-CN' : 'en', {
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

function FileRow({ client, sid, cwd, file, id, preview }: Scope & { id: string; file: WorkFile }) {
  const zh = useLocale().locale === 'zh-CN'
  const [status, setStatus] = useState<'checking' | 'same' | 'changed' | 'unavailable' | 'failed' | 'copied'>()
  const action = useRef(0)
  useLayoutEffect(() => () => { action.current++ }, [client, sid, cwd])
  const editor = window.agent?.editor
  const { path, format, bytes } = file
  const reveal = editor ? zh ? '在文件夹中显示' : 'Show in folder' : zh ? '复制相对路径' : 'Copy relative path'
  async function check(show: boolean) {
    const nonce = ++action.current
    setStatus('checking')
    try {
      const { state } = await client.checkWorkFile(sid, id, path)
      if (nonce !== action.current) return
      if (!show || state !== 'same') return setStatus(state)
      if (editor) {
        const result = await editor.open(cwd, path, undefined, undefined, 'reveal')
        if (nonce === action.current) setStatus(result.ok ? 'same' : 'failed')
      } else {
        await navigator.clipboard.writeText(path)
        if (nonce === action.current) setStatus('copied')
      }
    } catch { if (nonce === action.current) setStatus('failed') }
  }
  const label = status && {
    checking: zh ? '校验中' : 'Checking', same: zh ? '内容一致' : 'Verified', changed: zh ? '内容已变化' : 'Changed',
    unavailable: zh ? '文件不可用' : 'Unavailable', failed: zh ? '操作失败' : 'Action failed', copied: zh ? '路径已复制' : 'Path copied',
  }[status]
  return <div className="wl-file" data-format={format} data-state={status}>
    <span className="wt-page" aria-hidden>{format === 'docx' ? 'W' : format === 'pdf' ? 'PDF' : format === 'pptx' ? 'P' : format === 'png' ? 'PNG' : 'X'}</span>
    <span className="wl-name"><bdi>{path}</bdi><small>{fmtSize(bytes)}<span role="status">{label && ' · ' + label}</span></small></span>
    {preview && <WorkPreviewButton sid={sid} client={client} reference={id} file={file} />}
    <button type="button" data-testid="work-library-file-check" onClick={() => void check(false)} disabled={status === 'checking'}
      title={(zh ? '对比 SHA-256 · ' : 'Compare SHA-256 · ') + path}>{zh ? '校验' : 'Verify'}</button>
    {(editor || !!navigator.clipboard) && <button type="button" title={reveal} aria-label={reveal + ' · ' + path}
      disabled={status === 'checking' || status === 'changed' || status === 'unavailable'} onClick={() => void check(true)}>
      {editor ? <FolderOpen size={15} /> : <Copy size={15} />}
    </button>}
  </div>
}

function Details({ item, sid, client, cwd, onOpen, onReuse, canReuse, preview }: Props & { item: WorkLibraryItem }) {
  const zh = useLocale().locale === 'zh-CN'
  const title = waveLabel(item.title) || heading(zh)
  const sources = item.sources.flatMap(({ ref }) => {
    const url = workUrl(ref)
    return url || workPath(ref) ? [{ ref, url }] : []
  })
  const files = item.files.filter(workFile)
  return <section className="wl-detail" aria-label={title}>
    <div className="wl-page">
      <div className="wl-date"><time>{date(item.updatedAt, zh)}</time><span>·</span>
        {item.sessionId === sid ? zh ? '当前会话' : 'This chat' : zh ? '项目会话' : 'Project chat'}</div>
      <h3><bdi>{title}</bdi></h3>
      <p className="wl-summary">{maskText(item.summary)}</p>
      {!!files.length && <><h4>{zh ? '交付文件' : 'Deliverables'}</h4>
        {files.map(file => <FileRow preview={preview} key={file.path + file.digest} file={file} id={item.id} sid={sid} client={client} cwd={cwd} />)}</>}
      {!!sources.length && <><h4>{zh ? '原始资料' : 'Sources'}</h4>
        {sources.map(({ ref, url }, index) => url
          ? <a key={index} className="wl-source" href={url.href} title={url.href} target="_blank" rel="noopener noreferrer">
            <Globe2 size={14} /><bdi>{url.hostname + url.pathname}</bdi><ArrowUpRight size={13} /></a>
          : <div key={index} className="wl-source"><FileText size={14} /><bdi>{ref}</bdi></div>)}</>}
    </div>
    <div className="wl-actions">
      <small>{canReuse ? zh ? '带入摘要和来源记录，执行时重新核对。' : 'Reuse the summary and references. Inputs are checked again.'
        : zh ? '在可发起协作的空闲会话中沿用。' : 'Reuse in an idle chat with teams enabled.'}</small>
      <button type="button" data-testid="work-library-jump" onClick={() => onOpen(item.sessionId, item.workId)}>
        {zh ? '回到原会话' : 'Open chat'}<ArrowUpRight size={14} /></button>
      <button type="button" className="wl-use" data-testid="work-library-reuse" disabled={!canReuse}
        onClick={() => onReuse({ id: item.id, title })}><ArrowUpLeft size={15} />{zh ? '沿用这份成果' : 'Use this result'}</button>
    </div>
  </section>
}

function Results(props: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const { client, sid } = props
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [response, setResponse] = useState<Page | null>()
  const [selection, setSelection] = useState('')
  const q = query.trim()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setResponse(undefined)
    setSelection('')
    const load = async () => {
      try {
        const page = await client.workLibrary(sid, { q, offset, limit: pageSize, signal })
        if (signal.aborted) return
        if (offset > 0 && !page.items.length) return setOffset(0)
        setResponse(page)
      } catch { if (!signal.aborted) setResponse(null) }
    }
    const timer = setTimeout(() => void load(), q ? 160 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [client, sid, q, offset, attempt])
  const results = response?.enabled ? response.items : []
  const selected = results.find(item => item.id === selection) ?? results[0]
  const search = zh ? '搜索标题、摘要、文件或来源' : 'Search titles, summaries, files or sources'
  return <div className="wl-grid">
    <div className="wl-index">
      <div className="wl-search"><Search size={15} aria-hidden /><input type="search" autoComplete="off" value={query}
        data-testid="work-library-search" aria-label={search} placeholder={search} maxLength={120}
        onChange={e => { setQuery(e.target.value); setOffset(0) }}
        onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); list.current?.querySelector<HTMLButtonElement>('button')?.focus() } }} />
      </div>
      <div className="wl-list" ref={list}>
        {response && response.enabled && <div className="wl-count" role="status">{zh ? response.total + ' 份成果' : response.total + (response.total === 1 ? ' result' : ' results')}</div>}
        {results.map((item, i) => <button type="button" key={item.id} data-testid="work-library-item" aria-pressed={item === selected}
          onClick={() => setSelection(item.id)} onKeyDown={e => {
            if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
            e.preventDefault()
            const buttons = list.current?.querySelectorAll<HTMLButtonElement>('button')
            const index = i + (e.key === 'ArrowDown' ? 1 : -1)
            const target = results[index]
            if (target) { buttons?.[index]?.focus(); setSelection(target.id) }
          }}>
          <bdi>{waveLabel(item.title) || heading(zh)}</bdi>
          <span><time>{date(item.updatedAt, zh)}</time>
            {!!item.files.length && <small>{item.files.filter(workFile).map(f => f.format.toUpperCase()).join(' · ')}</small>}</span>
        </button>)}
      </div>
      {response && response.total > pageSize && <div className="wl-more">
        <button type="button" disabled={!offset} aria-label={zh ? '上一页' : 'Previous page'} onClick={() => setOffset(offset - pageSize)}><ChevronLeft size={15} /></button>
        {offset / pageSize + 1} / {Math.ceil(response.total / pageSize)}
        <button type="button" disabled={offset + pageSize >= response.total} aria-label={zh ? '下一页' : 'Next page'} onClick={() => setOffset(offset + pageSize)}><ChevronRight size={15} /></button>
      </div>}
    </div>
    {selected ? <Details key={selected.id} {...props} item={selected} /> :
      <div className="wl-empty" role="status">
        <FoldSprite size={78} active={response === undefined} />
        {response === undefined ? zh ? '正在查找成果…' : 'Loading results…'
          : response === null ? zh ? '无法加载项目成果。' : 'Could not load results.'
          : !response.enabled ? zh ? '当前会话未启用历史成果检索，请检查记忆与历史会话设置。' : 'Review memory and past chat settings to enable search in this chat.'
          : q ? zh ? '没有匹配的成果，试试文件名。' : 'No matches. Try a file name.'
          : zh ? '完成综合任务后，可以在这里查阅和沿用成果。' : 'Find and reuse completed general tasks here.'}
        {response === null && <button type="button" onClick={() => setAttempt(n => n + 1)}><RefreshCw size={14} />{zh ? '重试' : 'Retry'}</button>}
      </div>}
  </div>
}

export function WorkLibrary(props: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const titleId = useId()
  const [tab, setTab] = useState<'results' | 'background' | 'lessons' | 'baselines'>(props.baselines && props.baselineWork ? 'baselines' : props.lessons && props.lessonWork ? 'lessons' : 'results')
  const inBaselines = props.baselines && tab === 'baselines'
  const inLessons = props.lessons && tab === 'lessons'
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const focus = document.activeElement as HTMLElement | null
    const root = panel.current
    root?.querySelector<HTMLElement>('.wl-search input, .wl-tabs [aria-pressed=true]:not(:first-child)')?.focus()
    return () => focus?.focus({ preventScroll: true })
  }, [])
  // A background row can finish and disappear while its button has focus.
  // Keep Escape and Tab in this dialog even if focus falls back to the body.
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const root = panel.current
      if (e.isComposing || !root || (e.key !== 'Escape' && e.key !== 'Tab') || document.querySelector('.wp-overlay')) return
      const overlay = e.target instanceof Element && e.target.closest('.overlay')
      if (overlay && !overlay.contains(root)) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); props.onClose(); return }
      const targets = Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href]'))
      const outside = !root.contains(document.activeElement)
      if (outside || e.target === (e.shiftKey ? targets[0] : targets.at(-1))) {
        e.preventDefault()
        e.stopPropagation()
        targets.at(e.shiftKey ? -1 : 0)?.focus()
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [props.onClose])
  return <div className="overlay wl-overlay" onPointerDown={e => { if (e.target === e.currentTarget) props.onClose() }}>
    <div className="wl-panel pop-in" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} data-testid="work-library">
      <div className="wl-head">
        <LibraryBig size={18} aria-hidden /><h2 id={titleId}>{heading(zh)}</h2>
        <span className="wl-project">{maskText(props.cwd.split(/[\\/]/).filter(Boolean).pop() ?? '')}</span>
        <button type="button" className="wl-close" onClick={props.onClose} aria-label={zh ? '关闭工作台' : 'Close work library'}><X size={17} /></button>
      </div>
      <div className="wl-tabs">
        <button type="button" aria-pressed={tab !== 'background' && !inLessons && !inBaselines} onClick={() => setTab('results')}><BookMarked size={14} />{zh ? '项目成果' : 'Results'}</button>
        <button type="button" aria-pressed={tab === 'background'} data-testid="work-library-background" onClick={() => setTab('background')}>
          {zh ? '后台任务' : 'Background tasks'}</button>
        {props.baselines && <button type="button" aria-pressed={!!inBaselines} data-testid="work-library-baselines" onClick={() => setTab('baselines')}>
          {zh ? '对比基线' : 'Baselines'}</button>}
        {props.lessons && <button type="button" aria-pressed={!!inLessons} data-testid="work-library-lessons" onClick={() => setTab('lessons')}>
          {zh ? '纠错经验' : 'Lessons'}</button>}
      </div>
      {inBaselines ? <WorkBaselines key={props.sid} client={props.client} sid={props.sid} workId={props.baselineWork} onOpen={props.onOpen} items={props.items} />
        : inLessons ? <WorkLessons key={props.sid} client={props.client} sid={props.sid} workId={props.lessonWork} onOpen={props.onOpen} />
        : tab === 'background' ? <div className="wl-background"><WorkBackground client={props.client} sid={props.sid} onOpen={props.onOpen} /></div>
        : <Results {...props} />}
    </div>
  </div>
}
