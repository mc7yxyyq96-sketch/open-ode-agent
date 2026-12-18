import type { AgentClient } from '@ode/client'
import type { FilePeekResponse } from '@ode/server'
import { ChartBar, CodeXml, FileText, LockKeyhole, PanelRightOpen, RefreshCw, Table2 } from 'lucide-react'
import { Component, useEffect, useMemo, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { getLocale } from '../i18n'
import { foldBars, foldPage, type FoldGrid, type FoldPage } from '../lib/fold-document'
import { langFromPath } from '../lib/highlight'
import { maskText } from '../lib/mask'
import { TokLine } from './Code'
import { useTokens } from './hooks'
import './fold-document.css'

type Props = { client: AgentClient; cwd: string; path: string; revision: string; selector?: ReactNode; onOpen(): void }
type View = 'source' | 'table' | 'chart' | 'read'
type Refusal = Extract<FilePeekResponse, { ok: false }>['code'] | 'network'
const refusal: Record<Refusal, [string, string]> = {
  outside: ['文件位于工作区之外', 'Outside this workspace'],
  denied: ['读取规则禁止预览此文件', 'A read rule blocks this preview'],
  secret: ['已隐藏可能含有密钥的文件', 'Sensitive file hidden'],
  missing: ['文件已移动或不存在', 'File not found'],
  'not-a-file': ['只能预览文件', 'Only files can be previewed'],
  binary: ['暂不支持预览二进制文件', 'No preview for binary files'],
  network: ['读取失败，请重试', 'Could not read this file. Try again.'],
}

// Keep this rendering surface passive. The chat's code widgets, link handlers
// and remote image previews do not belong in an automatically opened file.
const passive: Components = {
  a: ({ children }) => <span className="fd-doc-link">{children}</span>,
  img: ({ alt }) => alt ? <em>{alt}</em> : null,
  input: ({ checked }) => <span>{checked ? '☑' : '☐'}</span>,
  table: ({ children }) => <div className="fd-doc-table-wrap"><table>{children}</table></div>,
}

// An extreme Markdown tree must not take down the surrounding agent session.
class SafeMarkdown extends Component<{ text: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    const { text } = this.props
    if (this.state.failed) return <pre className="fd-doc-fallback">{text}</pre>
    return <Markdown skipHtml remarkPlugins={[remarkGfm]} components={passive} urlTransform={() => ''}>{text}</Markdown>
  }
}

function Source({ text, path }: { text: string; path: string }) {
  const language = langFromPath(path)
  const toks = useTokens(text, language, !!language && text.length <= 50_000 && !/[^\n]{1800}/.test(text))
  return <pre className="fd-doc-source" dir="ltr"><code>
    {text.split('\n').map((line, i) => <span className="fd-doc-line" key={i}>
      <span className="fd-doc-number" aria-hidden>{i + 1}</span>
      <span><TokLine fallback={line} toks={toks?.[i]} /></span>
    </span>)}
  </code></pre>
}

function Grid({ grid }: { grid: FoldGrid }) {
  return <table className="fd-doc-data">
    <thead><tr>{grid.headers.map((cell, i) => <th key={i} scope="col">{cell || '#' + (i + 1)}</th>)}</tr></thead>
    <tbody>{grid.rows.map((row, n) => <tr key={n}>
      {row.map((cell, i) => <td key={i} className={grid.measures.includes(i) ? 'fd-doc-numeric' : ''}>{cell}</td>)}
    </tr>)}</tbody>
  </table>
}

function Chart({ grid, zh }: { grid: FoldGrid; zh: boolean }) {
  const [index, setIndex] = useState(grid.measures[0])
  return <section className="fd-doc-chart">
    <label>{zh ? '数值列' : 'Value column'}
      <select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {grid.measures.map(i => <option key={i} value={i}>{grid.headers[i] || '#' + (i + 1)}</option>)}
      </select>
    </label>
    <ol>{foldBars(grid, index).map((bar, i) => <li key={i}>
      <span>{bar.label}</span><strong>{bar.text}</strong>
      <div className="fd-doc-scale" aria-hidden>
        <i style={{ left: bar.zero + '%' }} />
        <b data-negative={bar.negative} style={{ left: bar.left + '%', width: bar.width + '%' }} />
      </div>
    </li>)}</ol>
  </section>
}

function DocumentBody({ page, path, zh }: { page: FoldPage; path: string; zh: boolean }) {
  const { text, grid, markdown } = page
  const [view, setView] = useState<View>(grid ? 'table' : markdown ? 'read' : 'source')
  if (!text) return <p className="fd-doc-status">{zh ? '空文件' : 'Empty file'}</p>
  const views: View[] = ['source']
  if (markdown) views.unshift('read')
  if (grid?.measures.length) views.unshift('chart')
  if (grid) views.unshift('table')
  const labels = zh ? { read: '阅读', source: '源码', table: '表格', chart: '图表' }
    : { read: 'Read', source: 'Source', table: 'Table', chart: 'Chart' }
  return <>
    {views.length > 1 && <div className="fd-doc-views">
      {views.map(v => {
        const Icon = { source: CodeXml, chart: ChartBar, read: FileText, table: Table2 }[v]
        return <button key={v} type="button" data-view={v} aria-pressed={view === v} onClick={() => setView(v)}>
          <Icon size={13} aria-hidden />{labels[v]}
        </button>
      })}
      {grid && <small>{zh ? grid.rows.length + ' 行' : grid.rows.length + ' rows'}</small>}
    </div>}
    {(page.partial || page.masked) && <p className="fd-doc-warning" role="status">
      {[
        page.partial && (zh ? '仅预览开头部分' : 'Partial preview from the start'),
        page.masked && (zh ? '敏感内容已遮盖' : 'Sensitive values masked'),
      ].filter(Boolean).join(' · ')}
    </p>}
    <div className="fd-doc-scroll" key={view} tabIndex={0} role="region" aria-label={labels[view]}>
      {view === 'source' && <Source path={path} text={text} />}
      {view === 'read' && <article className="fd-doc-read">
        <SafeMarkdown text={text} />
      </article>}
      {view === 'table' && grid && <Grid grid={grid} />}
      {view === 'chart' && grid && <Chart grid={grid} zh={zh} />}
    </div>
  </>
}

/** Only the existing permission-checked file endpoint can supply the document. */
export function FoldDocument({ client, cwd, path, revision, selector, onOpen }: Props) {
  const zh = getLocale() === 'zh-CN'
  const [reload, setReload] = useState(0)
  const request = useMemo(() => ({ client, cwd, path, revision, reload }), [client, cwd, path, revision, reload])
  const [result, setResult] = useState<{ request: typeof request; page?: FoldPage; error?: Refusal }>()
  useEffect(() => {
    let current = true
    void (async () => {
      try {
        const response = await request.client.file(request.cwd, request.path)
        if (!current) return
        if (!response.ok) setResult({ request, error: response.code })
        else setResult({ request, page: foldPage(request.path, response.text, response.truncated) })
      } catch {
        if (current) setResult({ request, error: 'network' })
      }
    })()
    return () => { current = false }
  }, [request])
  // Clear the previous document on the render that changes identity, even before effect cleanup.
  const active = result?.request === request ? result : undefined
  const refresh = zh ? '重新读取文件' : 'Reload file'
  const open = zh ? '在文件面板打开' : 'Open in file panel'
  const title = maskText(path)
  return <section className="fd-doc" aria-label={title} aria-busy={!active}>
    <header>
      <FileText size={16} aria-hidden />{selector ?? <bdi title={title}>{title}</bdi>}
      <button type="button" className="fd-doc-reload" title={refresh} aria-label={refresh} onClick={() => setReload(n => n + 1)}>
        <RefreshCw size={14} />
      </button>
      {active?.page && <button type="button" className="fd-doc-open" aria-label={open} title={open} onClick={onOpen}>
        <PanelRightOpen size={15} />
      </button>}
    </header>
    {!active && <p className="fd-doc-status" role="status">{zh ? '正在读取…' : 'Reading…'}</p>}
    {active?.error && <p className="fd-doc-status" role="status">
      <LockKeyhole size={16} />{refusal[active.error][zh ? 0 : 1]}
    </p>}
    {active?.page && <DocumentBody page={active.page} path={path} zh={zh} />}
  </section>
}
