// BL-220: remembers the approvals / questions a chat answered lately. A second answer to the same request (a double
// tap, or two windows answering at the same moment) gets a clear 409 `already_answered` with what the first answer
// was, so clients can say "already answered" instead of showing "no such pending request". INV-7a: also when each
// approval was asked.
import { redactDisplayDeep } from '@ode/core'
import type { AlreadyAnsweredResponse } from './protocol'

const KEEP = 200
/** INV-7g: also whether a draft was approved with changed text (修改后批准) */
type Kept = Omit<AlreadyAnsweredResponse, 'error' | 'code'> & { edited?: true }

type Ev = { type: string; requestId?: string; decision?: string; reply?: unknown; aborted?: boolean; edited?: true }

export class RecentAnswers {
  private map = new Map<string, Kept>()
  private asked = new Map<string, number>()
  constructor(private now: () => number = Date.now) {}
  /** looks at an emitted event; keeps permission / question results */
  note(e: Ev) {
    if (!e.requestId) return
    if (e.type === 'permission.request' || e.type === 'question.request') return this.keep(this.asked, e.requestId, this.now()) // INV-7e: questions too
    if (e.type === 'permission.result') {
      this.put(e.requestId, { kind: 'approval', ...(e.decision ? { decision: e.decision } : {}), ...(e.edited ? { edited: true as const } : {}), at: new Date(this.now()).toISOString() })
    } else if (e.type === 'question.result') {
      const skipped = !!e.aborted || !!(e.reply && typeof e.reply === 'object' && (e.reply as { skipped?: unknown }).skipped)
      this.put(e.requestId, { kind: 'question', ...(skipped ? { skipped: true } : {}), at: new Date(this.now()).toISOString() })
    }
  }
  /**
   * INV-7e: extra wire fields for an event about to go out: a question.result's reply is shown masked (core
   * redactDisplayDeep; the model still gets what was typed)
   */
  tag(e: Ev): { reply?: unknown } {
    if (e.type === 'question.result') return e.reply ? { reply: redactDisplayDeep(e.reply).value } : {}
    return {}
  }
  /** INV-7a: when this approval was asked (ms), if this chat asked it lately */
  askedAt(requestId: string): number | undefined {
    return this.asked.get(requestId)
  }
  /** the earlier answer as a 409 body, or undefined when this request was never answered here */
  get(requestId: string, kind: 'approval' | 'question'): (AlreadyAnsweredResponse & { edited?: true }) | undefined {
    const r = this.map.get(requestId)
    if (!r || r.kind !== kind) return undefined
    return { error: kind === 'approval' ? 'this approval was already answered' : 'this question was already answered', code: 'already_answered', ...r }
  }
  get size() {
    return this.map.size
  }
  private put(id: string, r: Kept) {
    this.keep(this.map, id, r)
  }
  private keep<V>(m: Map<string, V>, id: string, v: V) {
    m.delete(id)
    m.set(id, v)
    while (m.size > KEEP) m.delete(m.keys().next().value!)
  }
}
