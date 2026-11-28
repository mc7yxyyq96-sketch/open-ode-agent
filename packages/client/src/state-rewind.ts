// BL-024 rewind notices and INV-2a 「时光倒流」 restore points: the notice a rewind leaves in the chat, with the undo button's target
import type { ShellChange } from '@ode/core'
import type { WireEvent } from '@ode/server'
import type { ChatItem, ChatState } from './state'

type Rewound = Extract<WireEvent, { type: 'session.rewound' }>
type Undone = Extract<WireEvent, { type: 'session.rewind_undone' }>

/** what the desktop draws for a rewind notice (the plain `text` stays for other clients) */
export interface RewindNoticeInfo {
  prompt: string
  code: boolean
  conversation: boolean
  restored: number
  /** files left as you changed them (absolute paths) */
  kept: string[]
  /** INV-2b: the rewind went back to just before this tool call */
  step?: { label: string; position: number; total: number }
  /** INV-2a: the restore point "Undo rewind" puts back; unset once undone or when nothing was touched */
  undo?: number
  /** INV-2a: set once undone: files put back / files changed after the rewind and left alone; INV-2c: what the chat did */
  undone?: { restored: number; kept: string[]; chat?: 'restored' | 'changed'; /** INV-2d */ shell?: ShellChange }
  /** INV-2c: the cut-off messages are in the restore point (undo brings them back) */
  chat?: boolean
  /** INV-2c: once undone, the point that redoes the rewind; `redone` once it was redone (then `undo` is the new point) */
  redo?: number
  redone?: boolean
  /** INV-2d: what the rewind put back in the agent shell (folder, variables; secret values never sent) */
  shell?: ShellChange
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** INV-2d: `agent shell back in sub · 2 variables` (names only; values never) */
export function shellSummary(c: ShellChange): string {
  const parts = [...(c.cwd ? [`back in ${c.cwd.to || '.'}`] : []), ...(c.env.length ? [plural(c.env.length, 'variable')] : [])]
  return `agent shell ${parts.join(', ')}`
}

/** the chat after a `session.rewound` event: messages from the cut gone (conversation), a notice with an undo target */
export function foldRewound(st: ChatState, e: Rewound, id: string, clip: (s: string) => string): ChatState {
  let items = st.items
  // INV-2c: a mid-turn cut (`at`) is not drawn from the items: the client reloads the chat
  if (e.conversation && e.at === undefined) {
    const cut = items.findIndex((it) => it.kind === 'user' && it.index !== undefined && it.index >= e.index)
    if (cut >= 0) items = items.slice(0, cut)
  }
  const kept = e.kept ?? []
  const files = e.code ? `${plural(e.restored.length, 'file')} restored${kept.length ? ` · ${kept.length} kept as you changed them` : ''}` : 'files kept as they are'
  const where = e.step ? `step “${e.step.label}” (${e.step.position} of ${e.step.total})` : `“${clip(e.prompt)}”`
  const text = (e.conversation ? `Rewound to before ${where} · ${files}` : `Code rewound to before ${where} · ${files} · conversation kept`) + (e.shell ? ` · ${shellSummary(e.shell)}` : '')
  const rewind: RewindNoticeInfo = { prompt: e.prompt, code: e.code, conversation: e.conversation, restored: e.restored.length, kept, ...(e.step ? { step: { label: e.step.label, position: e.step.position, total: e.step.total } } : {}), ...(e.restorePoint !== undefined ? { undo: e.restorePoint } : {}), ...(e.conversation && e.restorePoint !== undefined ? { chat: true } : {}), ...(e.shell ? { shell: e.shell } : {}) }
  return { ...st, items: [...items, { kind: 'notice', id, text, rewind }] }
}

/** `session.rewind_undone`: the notice of that rewind says what came back and offers redo (INV-2c); a redo offers undo again */
export function foldRewindUndone(st: ChatState, e: Undone): ChatState {
  const redo = e.kind === 'undo'
  const chat = e.chat === 'restored' || e.chat === 'changed' ? e.chat : undefined
  const undone = { restored: e.restored.length, kept: e.kept, ...(chat ? { chat } : {}), ...(e.shell ? { shell: e.shell } : {}) }
  const tail = redo ? 'Rewind redone' : `Rewind undone · ${plural(undone.restored, 'file')} put back${e.kept.length ? ` · ${e.kept.length} changed since, kept` : ''}${chat === 'restored' ? ' · conversation restored' : ''}`
  let hit = false
  const items = st.items.map((it): ChatItem => {
    if (it.kind !== 'notice' || !it.rewind || (redo ? it.rewind.redo : it.rewind.undo) !== e.id) return it
    hit = true
    const { undo: _u, redo: _r, undone: _d, redone: _rd, ...rest } = it.rewind
    const left = e.kept.length || e.chat === 'changed' // the point stays for what could not change back
    const next: RewindNoticeInfo = redo
      ? { ...rest, redone: true, ...(e.redo !== undefined ? { undo: e.redo } : {}) }
      : { ...rest, undone, ...(left ? { undo: e.id } : {}), ...(e.redo !== undefined ? { redo: e.redo } : {}) }
    return { ...it, text: `${it.text.split(' · Rewind ')[0]} · ${tail}`, rewind: next }
  })
  return hit ? { ...st, items } : st
}

/** INV-2c: the chat reloaded after its messages changed (undo / redo / a mid-turn cut); rewind notices stay for their buttons */
export function withHistory(st: ChatState, items: ChatItem[]): ChatState {
  return { ...st, items: [...items, ...st.items.filter((it) => it.kind === 'notice' && it.rewind)] }
}
