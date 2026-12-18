import type { AgentClient } from '@ode/client'
import type { WorkFilePreview } from '@ode/server'
import { ChevronLeft, ChevronRight, Eye, FileSearch, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocale } from '../i18n/react'
import { fmtSize } from '../lib/file-refs'
import { maskOutput } from '../lib/mask'
import type { WorkFile } from '../lib/work-team'
import './work-preview.css'

type Props = { client: AgentClient; sid: string; reference: string; file: WorkFile }
type Position = { page: number; sheet?: string; top: number; left: number }
type Content = Extract<WorkFilePreview, { state: 'same' }>['content']
// No file contents in the position cache. A shared project and identical file
// bytes do not entitle another chat to that user's place in the document.
const positions = new WeakMap<AgentClient, Map<string, Position>>()
const origin = { page: 1, top: 0, left: 0 }

export function WorkPreviewButton(props: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const { sid, file, reference, client } = props
  const scope = JSON.stringify([sid, reference, file.path, file.digest])
  const [shown, open] = useState<{ scope: string; client: AgentClient }>()
  useLayoutEffect(() => {
    if (shown && (shown.client !== client || shown.scope !== scope)) open(undefined)
  }, [shown, scope, client])
  const label = zh ? '预览' : 'Preview'
  return <>
    <button className="wp-open" type="button" data-testid="work-preview-open" data-format={file.format} aria-haspopup="dialog"
      aria-label={label + ' · ' + file.path} title={label + ' · ' + file.path} onClick={() => open({ scope, client })}>
      <Eye size={15} aria-hidden /><span>{label}</span>
    </button>
    {shown?.scope === scope && shown.client === client && createPortal(
      <Preview key={scope} {...props} scope={scope} close={() => open(undefined)} />, document.body)}
  </>
}

const decimal = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

function Sheet({ data }: { data: Extract<Content, { kind: 'table' }> }) {
  const brief = data.rows[0].length === 1
  if (brief) return <article className="wp-copy">
    {data.rows.map(([line], i) => !i && !data.offset ? <h3 key={i}>{maskOutput(line)}</h3> : <p key={i}>{maskOutput(line)}</p>)}
  </article>
  const [first, ...rest] = data.rows
  const head = data.offset ? data.columns : first
  return <table aria-label={data.sheet}>
    {head && <thead><tr>{head.map((h, i) => <th key={i} scope="col">{maskOutput(h)}</th>)}</tr></thead>}
    <tbody>{(data.offset ? data.rows : rest).map((row, i) => <tr key={i}>
      {row.map((s, j) => <td key={j} data-number={decimal.test(s) || undefined}><bdi>{maskOutput(s)}</bdi></td>)}
    </tr>)}</tbody>
  </table>
}

function ContentView({ data, file }: { data: Content; file: WorkFile }) {
  const zh = useLocale().locale === 'zh-CN'
  if (data.kind === 'table') return <Sheet data={data} />
  if (data.kind === 'image') return <img src={'data:image/png;base64,' + data.data} alt={file.path} width={data.width} height={data.height} />
  return <pre className="wp-copy">{maskOutput(data.text) || (zh ? '这一页没有可读文字。' : 'No readable text on this page.')}</pre>
}

function Preview({ client, sid, reference, file, scope, close }: Props & { scope: string; close(): void }) {
  const zh = useLocale().locale === 'zh-CN'
  const label = useId()
  const panel = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [where, move] = useState<Position>(() => positions.get(client)?.get(scope) ?? origin)
  const [reply, setReply] = useState<{ position: Position; result: WorkFilePreview | null }>()
  const result = reply?.position === where ? reply.result : undefined
  const data = result?.state === 'same' ? result.content : undefined
  const pages = data && data.kind !== 'image' ? data.pages : 1
  const snapshot = () => ({ ...where, top: body.current?.scrollTop ?? 0, left: body.current?.scrollLeft ?? 0 })
  const refresh = () => move(snapshot())
  const page = (next: number) => move({ ...origin, page: next, sheet: where.sheet })
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLButtonElement>('[data-testid="work-preview-close"]')?.focus({ preventScroll: true })
    return () => opener?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    const controller = new AbortController()
    if (!panel.current?.contains(document.activeElement)) {
      panel.current?.querySelector<HTMLButtonElement>('[data-testid="work-preview-close"]')?.focus({ preventScroll: true })
    }
    const { signal } = controller
    const setResult = (result: WorkFilePreview | null) => setReply({ position: where, result })
    void client.previewWorkFile(sid, reference, file.path, file.digest, { page: where.page, sheet: where.sheet, signal })
      .then(next => {
        if (signal.aborted) return
        if (next.state === 'same' && (next.path !== file.path || next.digest !== file.digest ||
          (next.content.kind !== 'image' && next.content.page !== where.page) ||
          (where.sheet && (next.content.kind !== 'table' || next.content.sheet !== where.sheet)))) setResult(null)
        else setResult(next)
      }).catch(() => { if (!signal.aborted) setResult(null) })
    return () => controller.abort()
  }, [client, file.path, file.digest, reference, where, sid])
  useLayoutEffect(() => {
    const view = body.current
    if (!view || !data) return
    view.scrollTop = where.top
    view.scrollLeft = where.left
    panel.current?.querySelector<HTMLElement>('[data-testid=work-preview-sheet][aria-pressed=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return () => {
      const cache = positions.get(client) ?? new Map<string, Position>()
      cache.delete(scope)
      if (cache.size >= 64) cache.delete(cache.keys().next().value!)
      cache.set(scope, { ...where, top: view.scrollTop, left: view.scrollLeft })
      positions.set(client, cache)
    }
  }, [data, where, client, scope])

  // Sheet and page controls unmount during validation. Keep the modal's
  // keyboard handling active even if the document body receives focus.
  useLayoutEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const root = panel.current
      if (!root || e.isComposing || (e.key !== 'Escape' && e.key !== 'Tab')) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
      const focus = Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]'))
      if (!root.contains(document.activeElement) || e.target === (e.shiftKey ? focus[0] : focus.at(-1))) {
        e.preventDefault()
        e.stopPropagation()
        focus.at(e.shiftKey ? -1 : 0)?.focus()
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [close])

  const status = result?.state
  const error = status === 'changed' ? zh ? '文件与交付版本不同，已隐藏内容。' : 'File differs from the delivered version. Content hidden.'
    : status === 'unavailable' ? zh ? '原记录、文件或读取授权不可用。' : 'The original record, file or permission is unavailable.'
      : status === 'unsupported' ? zh ? '此内容无法安全预览。请检查文档格式、大小或本机 PDF 文本支持。' : 'Preview unavailable. Check the document, size or PDF text support.'
        : zh ? '读取失败，请重试。' : 'Could not load the preview.'
  const verify = zh ? '重新校验' : 'Verify again'
  return <div className="overlay wp-overlay" onPointerDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) close() }}
    onKeyDown={e => e.stopPropagation()}>
    <div className="wp-panel pop-in" data-testid="work-preview" ref={panel} role="dialog" aria-modal="true" aria-labelledby={label}>
      <header><span className="wp-type">{file.format.toUpperCase()}</span><h2 id={label}><bdi>{file.path}</bdi></h2>
        <small>{fmtSize(file.bytes)}</small>
        <button type="button" data-testid="work-preview-refresh" title={verify} aria-label={verify}
          onClick={refresh} disabled={result === undefined}><RefreshCw size={15} /><span>{verify}</span></button>
        <button type="button" data-testid="work-preview-close" aria-label={zh ? '关闭预览' : 'Close preview'} onClick={close}><X size={18} /></button>
      </header>
      {data?.kind === 'table' && <nav aria-label={zh ? '工作表' : 'Sheets'}>
        {data.names.map(sheet => <button key={sheet} type="button" data-testid="work-preview-sheet" aria-pressed={sheet === data.sheet}
          onClick={() => { if (sheet !== data.sheet) move({ ...origin, sheet }) }}>{sheet}</button>)}
      </nav>}
      {data ? <div className="wp-body" data-testid="work-preview-content" tabIndex={0} ref={body} data-kind={data.kind}>
        <ContentView data={data} file={file} />
      </div> : <div className="wp-blank" role="status">
        <FileSearch size={30} strokeWidth={1.45} />
        {result === undefined ? zh ? '正在校验交付版本…' : 'Checking the delivered file…'
          : <span data-testid="work-preview-error" data-state={status ?? 'error'}>{error}</span>}
        {status === 'unsupported' && (where.sheet || where.page > 1) &&
          <button type="button" onClick={() => move({ ...origin })}>{zh ? '返回首页' : 'Go to first page'}</button>}
      </div>}
      <footer>
        {data && <span className="wp-proof" title={'SHA-256 · ' + file.digest}>
          <ShieldCheck size={15} />{zh ? '打开时已校验' : 'Verified on open'}<code>{file.digest.slice(0, 10)}</code></span>}
        <small>{zh ? '只读' : 'Read only'}{data?.kind === 'text' ? zh ? ' · 提取文字' : ' · Text only'
          : data?.kind === 'table' ? zh ? ' · 单元格 · ' + data.total + ' 行' : ' · Cells · ' + data.total + ' rows'
            : data?.kind === 'image' ? ' · ' + data.width + ' × ' + data.height : ''}
          {data && data.kind !== 'image' && data.truncated ? zh ? ' · 长文本已截断' : ' · Text clipped' : ''}</small>
        {pages > 1 && <div className="wp-pager">
          <button type="button" data-testid="work-preview-prev" aria-label={zh ? '上一页' : 'Previous page'} disabled={where.page <= 1}
            onClick={() => page(where.page - 1)}><ChevronLeft size={16} /></button>
          <span>{where.page} / {pages}</span>
          <button type="button" data-testid="work-preview-next" aria-label={zh ? '下一页' : 'Next page'} disabled={where.page >= pages}
            onClick={() => page(where.page + 1)}><ChevronRight size={16} /></button>
        </div>}
      </footer>
    </div>
  </div>
}
