import { Check, Copy } from 'lucide-react'
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { normalizeLang, type Tok } from '../lib/highlight'
import { rehypeFresh, trackChunks, type Chunk } from '../lib/motion'
import { holdStreamingTail } from '../lib/md-stream'
import { useInView, useTokens } from './hooks'
import { t } from '../i18n'
import { MermaidBlock } from './MermaidBlock'
import { RefCode } from './FilePeek'
import { maskReply } from '../lib/mask' // INV-7i

export function TokLine({ toks, fallback }: { toks?: (Tok & { mark?: boolean })[]; fallback: string }) {
  if (!toks) return <>{fallback || '\u200b'}</>
  if (!toks.length) return <>{'\u200b'}</>
  return (
    <>
      {toks.map((t, i) => (
        <span
          key={i}
          className={t.mark ? 'wmark' : undefined}
          style={{ color: t.color, fontStyle: t.fontStyle === 1 ? 'italic' : undefined, fontWeight: t.fontStyle === 2 ? 600 : undefined }}
        >
          {t.content}
        </span>
      ))}
    </>
  )
}

export function CopyButton({ text, label = t('Copy') }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      className="icon-btn sm"
      aria-label={label}
      title={label}
      onClick={() => {
        void Promise.resolve(navigator.clipboard?.writeText(text)).then(
          () => {
            setOk(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setOk(false), 1400)
          },
          () => {},
        )
      }}
    >
      {ok ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

export const LANG_LABEL: Record<string, string> = { javascript: 'JavaScript', typescript: 'TypeScript', tsx: 'TSX', jsx: 'JSX', bash: 'Shell', python: 'Python', json: 'JSON', css: 'CSS', html: 'HTML', yaml: 'YAML', go: 'Go', rust: 'Rust', sql: 'SQL', diff: 'Diff', markdown: 'Markdown', mermaid: 'Mermaid' }

/** `numbers`: line-number gutter; `marks`: 1-based line → note (BL-165: widget error lines, shown tinted with the note as tooltip) */
export function CodeBlock({ code, lang, live, numbers, marks }: { code: string; lang?: string; live?: boolean; numbers?: boolean; marks?: ReadonlyMap<number, string> }) {
  const [ref, seen] = useInView<HTMLDivElement>()
  const n = normalizeLang(lang)
  const toks = useTokens(code, n, seen && !live)
  const lines = code.split('\n')
  const w = String(lines.length).length
  return (
    <div className={`codeblock${numbers ? ' numbered' : ''}`} ref={ref} style={numbers ? ({ '--ln-w': `${w}ch` } as CSSProperties) : undefined}>
      <div className="cb-head">
        <span className="cb-lang">{n ? LANG_LABEL[n] : lang || 'text'}</span>
        <CopyButton text={code} label={t('Copy code')} />
      </div>
      <pre className="cb-body">
        <code>
          {lines.map((l, i) => (
            <div className={`cb-line${marks?.has(i + 1) ? ' mark' : ''}`} key={i} data-line={numbers || marks ? i + 1 : undefined} title={marks?.get(i + 1)}>
              {numbers && (
                <span className="cb-ln" aria-hidden>
                  {i + 1}
                </span>
              )}
              <TokLine toks={toks?.[i]} fallback={l} />
            </div>
          ))}
        </code>
      </pre>
    </div>
  )
}

const text = (c: ReactNode): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map(text).join('') : c && typeof c === 'object' && 'props' in (c as any) ? text((c as any).props.children) : ''

/** per-message render options read by the shared Markdown components (keeps `components` one stable object) */
const MdOpts = createContext<{ live?: boolean }>({})

function MdPre({ children }: { children?: ReactNode }) {
  const { live } = useContext(MdOpts)
  const child: any = Array.isArray(children) ? children[0] : children
  const cls: string = child?.props?.className ?? ''
  const lang = /language-([\w+-]+)/.exec(cls)?.[1]
  const code = text(child?.props?.children).replace(/\n$/, '')
  if (normalizeLang(lang) === 'mermaid' || lang?.toLowerCase() === 'mermaid') return <MermaidBlock code={code} live={live} />
  return <CodeBlock code={code} lang={lang} live={live} />
}

/**
 * Module-level, so every paint of a streaming answer hands react-markdown the SAME component types. An
 * inline `components={{ table: () => … }}` made new function types each token, so React unmounted and
 * re-created every table, code block and widget per chunk, replaying their `reveal` entry animation
 * (the "tables flicker wildly while streaming" report).
 */
const MD_COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  pre: MdPre,
  // BL-106: `src/a.ts:12` in an answer opens the code peek (fenced blocks go through `pre` above)
  code: ({ children }) => <RefCode>{children}</RefCode>,
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
}
const REMARK = [remarkGfm]

export const Md = memo(function Md({ text: raw, live }: { text: string; live?: boolean }) {
  const full = useMemo(() => maskReply(raw), [raw]) // INV-7i: key formats + hinted keys masked, nothing guessed
  // an unfinished trailing table row (or a header without its delimiter yet) waits until its line ends
  const src = live ? holdStreamingTail(full) : full
  // BL-016: words that arrived in the last ~150ms are wrapped per chunk and fade in (CSS, ≤120ms)
  const painted = useRef(live ? 0 : src.length)
  const chunks = useRef<Chunk[]>([])
  const cuts = useMemo(() => {
    if (!live) return []
    chunks.current = trackChunks(chunks.current, painted.current, src.length, performance.now())
    return chunks.current.map((c) => c.at)
  }, [src, live])
  useEffect(() => {
    painted.current = src.length
  }, [src])
  const opts = useMemo(() => ({ live }), [live])
  return (
    <div className={`md ${live ? 'streaming' : ''}`}>
      <MdOpts.Provider value={opts}>
        <Markdown remarkPlugins={REMARK} rehypePlugins={cuts.length ? [[rehypeFresh, { cuts }]] : undefined} components={MD_COMPONENTS}>
          {src}
        </Markdown>
      </MdOpts.Provider>
    </div>
  )
})
