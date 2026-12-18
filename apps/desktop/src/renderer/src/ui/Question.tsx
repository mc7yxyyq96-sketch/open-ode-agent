import type { AskedQuestion } from '@ode/client'
import type { QuestionAnswerBody } from '@ode/server'
import { Check, CircleSlash, MessageCircleQuestion, PenLine, } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ToolItem } from '../lib/group'
import { answerSummary, buildReply, emptyDraft, isAnswered, pick, toggleOther, type Draft } from '../lib/question'
import { Kbd } from './Menu'
import { t as tr, tn } from '../i18n'

/**
 * AskUserQuestion card. While open: one block per question with option tiles (radio or checkbox),
 * an "Other" free-text answer, number keys for the active question, ↵ to send and Esc to skip.
 * Once answered it collapses into a compact Q → A summary that stays in the transcript.
 */
type Answer = (reply: QuestionAnswerBody) => void | Promise<boolean | void>
const obscured = () => !!document.querySelector('.overlay, [aria-modal=true], .menu[role=menu], .jobs-pop, .inbox')

export function QuestionCard({ t, onAnswer }: { t: ToolItem; onAnswer?: Answer }) {
  const qs: AskedQuestion[] = t.question?.questions ?? []
  if (t.status === 'awaiting' && onAnswer) return <OpenQuestion key={t.question?.requestId} t={t} qs={qs} onAnswer={onAnswer} />
  return <AnsweredQuestion t={t} qs={qs} />
}

function OpenQuestion({ t, qs, onAnswer }: { t: ToolItem; qs: AskedQuestion[]; onAnswer: Answer }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => qs.map(emptyDraft))
  const [active, setActive] = useState(0)
  const [sent, setSent] = useState(false)
  const sending = useRef(false)
  const [failed, setFailed] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const texts = useRef<Array<HTMLInputElement | null>>([])
  const reply = buildReply(qs, drafts)
  const done = drafts.filter((d, i) => isAnswered(qs[i]!, d)).length

  const update = useCallback((i: number, f: (d: Draft) => Draft) => setDrafts((ds) => ds.map((d, j) => (j === i ? f(d) : d))), [])
  const submit = useCallback(
    async (r: QuestionAnswerBody | undefined) => {
      if (!r || sending.current) return
      sending.current = true
      setFailed(false)
      setSent(true)
      try {
        if ((await onAnswer(r)) !== false) return
      } catch {
        // Keep the user's answers and unlock this card for retry.
      }
      sending.current = false
      setSent(false)
      setFailed(true)
    },
    [onAnswer],
  )

  useEffect(() => {
    if (obscured()) return
    root.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    // take focus from the composer so number keys pick options; open questions start in the text field
    if (!qs[0]?.options?.length) texts.current[0]?.focus({ preventScroll: true })
    else root.current?.focus({ preventScroll: true })
  }, [])

  const choose = (i: number, label: string) => {
    const q = qs[i]!
    update(i, (d) => pick(q, d, label))
    setActive(i)
    // single choice: move on to the next unanswered question
    if (!q.multiSelect && i + 1 < qs.length && !drafts[i]!.selected.includes(label)) setActive(i + 1)
  }
  const other = (i: number) => {
    const on = !drafts[i]!.other
    update(i, (d) => toggleOther(qs[i]!, d, on))
    setActive(i)
    if (on) requestAnimationFrame(() => texts.current[i]?.focus())
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || obscured() || sending.current) return
      if (!(el instanceof HTMLElement) || !root.current?.contains(el)) return
      const typing = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        if (!reply || el.closest('button')) return
        e.preventDefault()
        submit(reply)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        if (typing) return root.current.focus({ preventScroll: true })
        submit({ skipped: true })
      } else if (!typing && !e.metaKey && !e.ctrlKey && /^[1-9]$/.test(e.key)) {
        const q = qs[active]
        const n = Number(e.key)
        const opts = q?.options ?? []
        if (!q || !opts.length || n > opts.length + 1) return
        e.preventDefault()
        if (n === opts.length + 1) other(active)
        else choose(active, opts[n - 1]!.label)
      } else if (!typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && qs.length > 1) {
        e.preventDefault()
        setActive((a) => Math.max(0, Math.min(qs.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))))
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  return (
    <div ref={root} tabIndex={-1} className="card qcard" role="group" aria-label={tr('Question from the agent')}>
      <div className="q-head">
        <span className="q-badge">
          <MessageCircleQuestion size={15} />
        </span>
        <span className="q-title">{qs.length > 1 ? tr('{n} questions for you', { n: qs.length }) : tr('A question for you')}</span>
        <span className="grow" />
        {qs.length > 1 && (
          <span className="q-progress" aria-label={tr('{done} of {total} answered', { done, total: qs.length })}>
            {qs.map((q, i) => (
              <span key={i} className={`dot ${isAnswered(q, drafts[i]!) ? 'on' : ''} ${i === active ? 'cur' : ''}`} />
            ))}
            <span className="mono">
              {done}/{qs.length}
            </span>
          </span>
        )}
      </div>
      {qs.map((q, i) => {
        const d = drafts[i]!
        const opts = q.options ?? []
        const multi = !!q.multiSelect
        return (
          <div key={i} className={`qblock ${i === active ? 'active' : ''}`} onMouseDown={() => setActive(i)} onFocus={() => setActive(i)}>
            <div className="q-text">
              {q.header && <span className="q-chip">{q.header}</span>}
              <span>{q.question}</span>
              {multi && <span className="q-hint">{tr('Pick any')}</span>}
            </div>
            {opts.length > 0 && (
              <div className="qopts" role={multi ? 'group' : 'radiogroup'} aria-label={q.question}>
                {opts.map((o, k) => {
                  const on = d.selected.includes(o.label)
                  return (
                    <button
                      key={o.label}
                      type="button"
                      className={`qopt ${on ? 'on' : ''}`}
                      disabled={sent}
                      role={multi ? 'checkbox' : 'radio'}
                      aria-checked={on}
                      onClick={() => choose(i, o.label)}
                    >
                      <span className={`qmark ${multi ? 'box' : 'radio'}`}>{on && <Check size={11} strokeWidth={3} />}</span>
                      <span className="qopt-body">
                        <span className="qopt-label">{o.label}</span>
                        {o.description && <span className="qopt-desc">{o.description}</span>}
                      </span>
                      {i === active && k < 9 && <Kbd>{String(k + 1)}</Kbd>}
                    </button>
                  )
                })}
                <button type="button" disabled={sent} className={`qopt other ${d.other ? 'on' : ''}`} role={multi ? 'checkbox' : 'radio'} aria-checked={d.other} onClick={() => other(i)}>
                  <span className={`qmark ${multi ? 'box' : 'radio'}`}>{d.other ? <Check size={11} strokeWidth={3} /> : <PenLine size={10} />}</span>
                  <span className="qopt-body">
                    <span className="qopt-label">{multi ? tr('Add a note') : tr('Something else')}</span>
                  </span>
                  {i === active && opts.length < 9 && <Kbd>{String(opts.length + 1)}</Kbd>}
                </button>
              </div>
            )}
            {(d.other || !opts.length) && (
              <input
                ref={(el) => {
                  texts.current[i] = el
                }}
                className="field q-input"
                placeholder={opts.length ? tr('Type your answer…') : tr('Type your answer, then ↵')}
                readOnly={sent}
                value={d.text}
                onFocus={() => setActive(i)}
                onChange={(e) => update(i, (x) => ({ ...x, text: e.target.value }))}
                aria-label={tr('Answer: {question}', { question: q.question })}
              />
            )}
          </div>
        )
      })}
      {failed && <p className="err pad" role="alert">{tr('Could not send your answer. Try again.')}</p>}
      <div className="q-foot">
        <span className="q-keys">
          {qs.some((q) => q.options?.length) && (
            <>
              <Kbd>1</Kbd>–<Kbd>9</Kbd> {tr('pick')}
            </>
          )}
          {qs.length > 1 && (
            <>
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> {tr('question')}
            </>
          )}
        </span>
        <span className="grow" />
        <button className="btn ghost" onClick={() => submit({ skipped: true })} disabled={sent} title={tr('Let the agent decide')}>
          {tr('Skip')} <Kbd>Esc</Kbd>
        </button>
        <button className="btn primary q-submit" onClick={() => submit(reply)} disabled={!reply || sent}>
          {reply ? tr('Send answers') : tn(qs.length - done, 'Answer {n} more', 'Answer {n} more')} <Kbd>↵</Kbd>
        </button>
      </div>
    </div>
  )
}

function AnsweredQuestion({ t, qs }: { t: ToolItem; qs: AskedQuestion[] }) {
  const reply = t.question?.reply
  const skipped = !!reply?.skipped
  const stopped = !!t.question?.aborted || t.status === 'denied' || (t.status === 'error' && !reply)
  return (
    <div className={`card qcard answered ${stopped ? 'stopped' : ''}`}>
      <div className="q-head">
        <span className="q-badge">{stopped || skipped ? <CircleSlash size={14} /> : <Check size={14} strokeWidth={2.5} />}</span>
        <span className="q-title">{stopped ? tr('Question not answered') : skipped ? tr('You skipped the question') : qs.length > 1 ? tr('You answered {n} questions', { n: qs.length }) : tr('You answered')}</span>
        <span className="grow" />
        {(stopped || skipped) && <span className="q-note">{stopped ? tr('Stopped before an answer') : tr('The agent will use its best judgement')}</span>}
      </div>
      {!stopped && !skipped && (
        <dl className="q-summary">
          {qs.map((q, i) => (
            <div key={i} className="q-row">
              <dt>
                {q.header && <span className="q-chip">{q.header}</span>}
                <span className="q-qtext">{q.question}</span>
              </dt>
              <dd>
                {answerSummary(reply, i).map((s) => (
                  <span key={s} className="q-ans">
                    {s}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {t.status === 'error' && t.output && !/^Interrupted/.test(t.output) && <pre className="out pad err">{t.output}</pre>}
    </div>
  )
}
