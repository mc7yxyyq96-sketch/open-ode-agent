// BL-251: the agent's Remember calls in words. The tool answers the model ("Remembered (mem_…, this project): … The user can review or delete it in
// Settings → Memory."); the row reads "Remembered · <the fact>" with what came of it (saved · this project / already
// saved / why it wasn't), and opening it shows the fact, where it applies and what happens next. Mirrors the CLI (BL-249).
import { t } from '../i18n'
import { SECRET_REASONS } from './propose-tool'

export type RememberState = 'saved' | 'duplicate' | 'failed'

export interface RememberView {
  state: RememberState
  /** the memory it saved or matched */
  id?: string
  /** where a new memory applies (unknown for an existing match) */
  scope?: 'project' | 'user'
  /** BL-MODE-7: a user memory kept to Assistant (life memory) or Coding chats */
  space?: 'assistant' | 'coding'
  /** the fact as stored */
  text?: string
  /** why it wasn't saved, in words (state 'failed') */
  error?: string
}

/** the tool's answer → what came of it (undefined for anything else, e.g. an error) */
export function parseRememberOutput(out: string | undefined): RememberView | undefined {
  if (!out) return
  const s = out.trim()
  const dup = /^Already remembered \(([^)]+)\): ([\s\S]*)$/.exec(s)
  if (dup) return { state: 'duplicate', id: dup[1]!, text: dup[2]! }
  const ok = /^Remembered \(([^,()\s]+), (this project|all projects|Assistant chats|Coding chats)\): ([\s\S]*?)(?:\nThe user can review or delete it in Settings → Memory\.)?$/.exec(s)
  if (ok) return { state: 'saved', id: ok[1]!, scope: ok[2] === 'this project' ? 'project' : 'user', ...(ok[2] === 'Assistant chats' ? { space: 'assistant' as const } : ok[2] === 'Coding chats' ? { space: 'coding' as const } : {}), text: ok[3]! }
  return
}

const secretWhy = (why: string) => ((SECRET_REASONS as readonly string[]).includes(why) ? t(why) : why)
const REMEMBER_ERRORS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/^A memory can be at most (\d+) characters \(this one has (\d+)\)\. Keep it to one short fact\.$/, (m) => t('Too long: {n} characters (at most {max}).', { n: m[2]!, max: m[1]! })],
  [/^Not saved: ([\s\S]+)\. Memories never store secrets\.$/, (m) => t('Not saved because {why}. Memories never keep secrets.', { why: secretWhy(m[1]!) })],
  [/^Memory is full \((\d+) items\)\. Delete some in Settings → Memory first\.$/, (m) => t('Memory is full ({n} items). Forget some in Settings → Memory first.', { n: m[1]! })],
  [/^A memory needs some text\.$/, () => t('It needs some text.')],
]

/** a refused Remember call's output → why, in words (undefined for anything else) */
export function rememberErrorText(out: string | undefined): string | undefined {
  if (!out) return
  const s = out.trim()
  for (const [re, f] of REMEMBER_ERRORS) {
    const m = re.exec(s)
    if (m) return f(m)
  }
  return
}

/** what came of it, on the right of the row */
export function rememberOutcome(v: RememberView | undefined): string | undefined {
  if (!v) return
  if (v.state === 'saved') return v.scope === 'project' ? t('saved · this project') : v.space === 'assistant' ? t('saved · Assistant only') : v.space === 'coding' ? t('saved · Coding only') : t('saved · everywhere')
  if (v.state === 'duplicate') return t('already saved')
  return
}

/** the line under the fact when the row is open */
export function rememberNote(v: RememberView): string {
  switch (v.state) {
    case 'saved':
      if (v.space === 'assistant') return t('Saved as life memory: only Assistant chats see it. Change that in Settings → Memory.')
      if (v.space === 'coding') return t('Saved for Coding chats in every project; Assistant chats don’t see it.')
      return v.scope === 'project' ? t('Saved for this project. The agent uses it from its next step.') : t('Saved for every project. The agent uses it from its next step.')
    case 'duplicate':
      return t('It was already saved; nothing new was added.')
    case 'failed':
      return v.error ?? t('It wasn’t saved.')
  }
}

/** Remember rows put the fact on its own line (≤2 lines), like lesson suggestions (BL-247) */
export const rememberRowWraps = (name: string | undefined) => name === 'Remember'

/** red when it wasn't saved */
export function rememberRowTone(status: string | undefined): '' | 'bad' {
  return status === 'error' ? 'bad' : ''
}
