import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ArrowUp, ArrowUpRight, Quote, Square, X } from 'lucide-react'
import { getLocale, t } from '../i18n'
import { foldAnswer, foldQuestion, foldQuote } from '../lib/fold-aside'
import { maskReply } from '../lib/mask'
import { sideCanAsk, sideToComposer, SIDE_MAX_QUESTION, type SideMsg } from '../lib/side-chat'
import './fold-aside.css'

type Props = {
  scroller: RefObject<HTMLElement | null>
  msgs: SideMsg[]
  onAsk: (question: string) => void
  onQuote?: (text: string) => void
  onStop: () => void
  onOpen: () => void
}
type Anchor = { range: Range; quote: string; open: boolean }

/** Mount beside the transcript, keyed by session. Keep the note inside the application's lock boundary. */
export function FoldAside(props: Props) {
  const { scroller } = props
  const [anchor, setAnchor] = useState<Anchor>()
  const note = useRef<HTMLDivElement>(null)
  const zh = getLocale() === 'zh-CN'
  const label = zh ? '接着这句问' : 'Ask about this'
  const close = () => setAnchor(undefined)
  const expand = () => {
    if (!anchor || note.current?.hidden || !scroller.current || foldQuote(scroller.current, anchor.range) !== anchor.quote) return close()
    setAnchor({ ...anchor, open: true })
  }

  useEffect(() => {
    if (anchor?.open) return
    const select = () => {
      const selection = document.getSelection()
      const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined
      const quote = scroller.current && range && foldQuote(scroller.current, range)
      setAnchor(quote && range ? { range: range.cloneRange(), quote, open: false } : undefined)
    }
    document.addEventListener('selectionchange', select)
    return () => document.removeEventListener('selectionchange', select)
  }, [scroller, anchor?.open])

  useEffect(() => {
    if (!anchor) return
    const outside = (e: PointerEvent) => {
      if (!note.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return
      if (e.key === 'Escape') close()
      else if (!anchor.open && e.altKey && e.code === 'KeyQ' && !e.ctrlKey && !e.metaKey) expand()
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [anchor])

  useLayoutEffect(() => {
    const box = note.current
    const view = scroller.current
    const stage = box?.parentElement
    if (!box || !view || !stage || !anchor) return
    const dock = stage.querySelector('.composer-dock')
    const thread = view.querySelector('.thread')
    const position = () => {
      const area = stage.getBoundingClientRect()
      const rect = anchor.range.getBoundingClientRect()
      const bottom = Math.min(area.bottom, dock?.getBoundingClientRect().top ?? area.bottom)
      const hidden = !view.contains(anchor.range.startContainer) || rect.bottom < area.top || rect.top > bottom
      box.hidden = hidden && !anchor.open
      const x = Math.min(rect.left - area.left, area.width - box.offsetWidth - 8)
      const y = rect.bottom + 8 + box.offsetHeight <= bottom ? rect.bottom + 8 : rect.top - box.offsetHeight - 8
      box.style.left = Math.max(8, x) + 'px'
      box.style.top = Math.max(6, Math.min(y, bottom - box.offsetHeight - 6) - area.top) + 'px'
      box.style.maxHeight = Math.max(0, bottom - area.top - 12) + 'px'
    }
    position()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    for (const el of [stage, thread, dock, box]) if (el) observer?.observe(el)
    view.addEventListener('scroll', position, { passive: true })
    window.addEventListener('resize', position)
    return () => {
      observer?.disconnect()
      view.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
    }
  }, [scroller, anchor])

  if (!anchor) return null
  return (
    <div className="fold-aside" ref={note}>
      {anchor.open ? <Note {...props} anchor={anchor} close={close} label={label} zh={zh} /> : (
        <div className="fa-options" onMouseDown={e => e.preventDefault()}>
          <button type="button" className="fa-prompt" title={label + ' · Alt+Q'} aria-keyshortcuts="Alt+Q" onClick={expand}>
            <Quote size={13} aria-hidden />{label}
          </button>
          {props.onQuote && <button type="button" className="fa-insert" onClick={() => {
            if (!note.current?.hidden && scroller.current && foldQuote(scroller.current, anchor.range) === anchor.quote) {
              props.onQuote?.(anchor.quote)
              document.getSelection()?.removeAllRanges()
            }
            close()
          }}>{t('Quote in message')}</button>}
        </div>
      )}
    </div>
  )
}

function Note({ anchor, scroller, msgs, onAsk, onOpen, onStop, close, label, zh }: Props & {
  anchor: Anchor; close: () => void; label: string; zh: boolean
}) {
  const [draft, setDraft] = useState('')
  const [stale, setStale] = useState(false)
  const [request, setRequest] = useState<{ index: number; question: string }>()
  const input = useRef<HTMLTextAreaElement>(null)
  const result = useRef<HTMLDivElement>(null)
  const answer = foldAnswer(msgs, request)
  const streaming = answer?.status === 'streaming'
  const busy = msgs.some(m => m.status === 'streaming')
  const question = foldQuestion(anchor.quote, draft)
  const allowed = !stale && question && sideCanAsk(msgs, question) === 'ok'
  const submit = () => {
    if (!allowed || !question || !scroller.current) return
    if (foldQuote(scroller.current, anchor.range) !== anchor.quote) return setStale(true)
    setRequest({ index: msgs.length, question })
    onAsk(question)
    setDraft('')
    input.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])
  useLayoutEffect(() => {
    if (result.current) result.current.scrollTop = result.current.scrollHeight
  }, [answer?.text])
  const hint = busy && !streaming ? (zh ? '旁聊正在回答…' : 'Side chat is busy…')
    : answer ? (zh ? '继续追问…' : 'Ask a follow-up…') : (zh ? '想了解什么？' : 'What would you like to ask?')
  return (
    <section className="fa-note" aria-label={label}>
      <header>
        <Quote size={14} aria-hidden /><strong>{label}</strong>
        <button type="button" onClick={() => { close(); onOpen() }}>{zh ? '打开旁聊' : 'Side chat'}<ArrowUpRight size={13} /></button>
        <button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={close}><X size={15} /></button>
      </header>
      <blockquote>{anchor.quote}</blockquote>
      {stale && <small role="alert">{zh ? '原文已变更，请重新选择' : 'The passage changed. Select it again.'}</small>}
      {answer && (
        <div className="fa-answer" ref={result} role="status" aria-busy={streaming}>
          {maskReply(answer.text)}
          {streaming && <span className="fa-cursor">…</span>}
          {answer.status === 'stopped' && <small>{zh ? '已停止' : 'Stopped'}</small>}
          {answer.status === 'error' && <small>{zh ? '追问失败，可在旁聊查看详情' : 'Ask failed. See side chat for details.'}</small>}
        </div>
      )}
      <textarea ref={input} value={draft} rows={2} placeholder={hint} aria-label={hint}
        maxLength={SIDE_MAX_QUESTION - sideToComposer(anchor.quote).length} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.shiftKey || e.repeat) return
          e.preventDefault()
          e.stopPropagation()
          submit()
        }} />
      <footer>
        <small>{zh ? '旁聊可见当前对话，不调用工具' : 'Side chat sees this chat · No tools'}</small>
        {streaming
          ? <button type="button" aria-label={zh ? '停止' : 'Stop'} onClick={onStop}><Square size={12} fill="currentColor" /></button>
          : <button type="button" aria-label={zh ? '发送' : 'Send'} onClick={submit} disabled={!allowed}><ArrowUp size={16} /></button>}
      </footer>
    </section>
  )
}
