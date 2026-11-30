// the agent's ProposeExperience calls in words. The tool answers the model ("Staged: rule "…" (this project). It
// matches candidate exp_… (1 run so far) …"); the row reads "Suggested a lesson · <title>" with what came of it, and
// opening it shows the lesson itself.
import { t, tn } from '../i18n'

export type ProposeState = 'new' | 'candidate' | 'active' | 'retired' | 'deleted' | 'failed'

export interface ProposeView {
  state: ProposeState
  kind?: 'rule' | 'skill' | 'role' | 'tool-note'
  scope?: 'project' | 'user'
  /** the lesson it matched (candidate / active / retired / deleted) */
  id?: string
  /** earlier successful chats for a matched candidate */
  runs?: number
  /** why it was retired or deleted, and whose words those are */
  reason?: string
  reasonBy?: 'user' | 'agent'
  /** why a suggestion was refused, in words (state 'failed') */
  error?: string
}

/** the tool's answer → what came of the suggestion (undefined for anything else, e.g. an error) */
export function parseProposeOutput(out: string | undefined): ProposeView | undefined {
  if (!out) return
  const del = /^Not proposed: the user deleted a similar lesson before(?: \((exp_[\w-]+)(?:: ([\s\S]*?)|, the user's reason: "([\s\S]*)")\))?\. Do not propose it again\.$/.exec(out.trim())
  if (del) {
    const v: ProposeView = { state: 'deleted' }
    if (del[1]) v.id = del[1]
    if (del[3] !== undefined) Object.assign(v, { reason: del[3], reasonBy: 'user' })
    else if (del[2] !== undefined) Object.assign(v, { reason: del[2], reasonBy: 'agent' })
    return v
  }
  const m = /^Staged: (rule|skill|role|tool-note) "[\s\S]*?" \((this project|all projects)\)\.([\s\S]*)$/.exec(out.trim())
  if (!m) return
  const base = { kind: m[1] as 'rule' | 'skill' | 'role' | 'tool-note', scope: m[2] === 'this project' ? 'project' : 'user' } as const
  const tail = m[3]!
  const ret = /^ It matches retired lesson (exp_[\w-]+)(?: \((?:the user retired it: "([\s\S]*?)"|([\s\S]*?))\))?\. It stays retired/.exec(tail)
  if (ret) {
    const v: ProposeView = { ...base, state: 'retired', id: ret[1]! }
    if (ret[2] !== undefined) Object.assign(v, { reason: ret[2], reasonBy: 'user' })
    else if (ret[3] !== undefined && ret[3] !== 'the user retired it') Object.assign(v, { reason: ret[3], reasonBy: 'agent' })
    return v
  }
  const act = /^ It matches active lesson (exp_[\w-]+);/.exec(tail)
  if (act) return { ...base, state: 'active', id: act[1]! }
  const cand = /^ It matches candidate (exp_[\w-]+) \((\d+) runs? so far\);/.exec(tail)
  if (cand) return { ...base, state: 'candidate', id: cand[1]!, runs: Number(cand[2]) }
  if (/^ It becomes a candidate/.test(tail)) return { ...base, state: 'new' }
  return
}

/** the VERB key of a call: lessons and skills read differently */
export const proposeVerbKey = (input: unknown) => ((input as any)?.kind === 'skill' ? 'ProposeExperience.skill' : 'ProposeExperience')

/** the words after the verb: the lesson's title (and "Everywhere" for one meant for every project) */
export function proposeArg(input: unknown): string {
  const i = (input ?? {}) as any
  const title = String(i.title ?? '').replace(/\s+/g, ' ').trim()
  return [title, i.scope === 'user' ? t('Everywhere') : ''].filter(Boolean).join(' · ')
}

/** what came of it, on the right of the row */
export function proposeOutcome(v: ProposeView | undefined, input?: unknown): string | undefined {
  if (!v) return
  const skill = (v.kind ?? (input as any)?.kind) === 'skill'
  switch (v.state) {
    case 'new':
      return t(skill ? 'new skill' : 'new lesson')
    case 'candidate':
      return tn(v.runs ?? 0, 'seen in {n} earlier chat', 'seen in {n} earlier chats')
    case 'active':
      return t('already in use')
    case 'retired':
      return t('matches a retired one')
    case 'deleted':
      return t('not saved · you deleted it')
    case 'failed':
      return
  }
}

/** the line under the lesson when the row is open */
export function proposeNote(v: ProposeView): string {
  switch (v.state) {
    case 'new':
      return t('It counts once this chat ends well. Only you can approve it.')
    case 'candidate':
      return t('This chat adds one more run if it ends well. Only you can approve it.')
    case 'active':
      return t('Already in use; this chat adds evidence for it.')
    case 'retired':
      return t('It stays retired unless you bring it back.')
    case 'deleted':
      return t('You deleted a similar lesson, so it wasn’t saved and won’t be suggested again.')
    case 'failed':
      return v.error ?? t('The suggestion was malformed.')
  }
}

/** "You retired it: “…”" / "Your reason: “…”" / "Retired automatically: …" ('' without a reason) */
export function proposeReason(v: ProposeView): string {
  if (!v.reason) return ''
  if (v.reasonBy === 'agent') return t('Retired automatically: {reason}', { reason: v.reason })
  return v.state === 'deleted' ? t('Your reason: “{reason}”', { reason: v.reason }) : t('You retired it: “{reason}”', { reason: v.reason })
}

// core's experience errors (packages/core/src/experience validateProposal and the store) were written for the
// model or for the CLI. These are the same in words a person reads, in the UI language.
/** core memorySecretReason texts (packages/core/src/memory) — the "why" inside "Not kept: …" */
export const SECRET_REASONS = [
  'it contains a private key or certificate',
  'it contains something that looks like an API key, token or password',
  'it looks like a password or passcode',
  'it looks like a key or token',
  'it contains a long random-looking string (a key or token?)',
  'it contains what looks like a card number',
] as const
const secretWhy = (why: string) => ((SECRET_REASONS as readonly string[]).includes(why) ? t(why) : why)

type ErrRule = [RegExp, (m: RegExpExecArray) => string]
const PROPOSE_ERRORS: ErrRule[] = [
  [/^A lesson needs a title and text\.$/, () => t('It needs a title and text.')],
  [/^The title can be at most (\d+) characters\.$/, (m) => t('The title is longer than {n} characters.', { n: m[1]! })],
  [/^A rule can be at most (\d+) characters \(this one has (\d+)\)\.$/, (m) => t('Too long for a rule: {n} characters (at most {max}).', { n: m[2]!, max: m[1]! })],
  [/^A skill can be at most (\d+) characters \(this one has (\d+)\)\.$/, (m) => t('Too long for a skill: {n} characters (at most {max}).', { n: m[2]!, max: m[1]! })],
  [/^Not kept: ([\s\S]+)\. Experience never stores secrets\.$/, (m) => t('Not kept because {why}. Lessons never keep secrets.', { why: secretWhy(m[1]!) })],
  [/^At most (\d+) lessons per turn; keep the most useful ones\.$/, (m) => t('Only {n} lessons can be suggested per turn; this one was left out.', { n: m[1]! })],
  // before an all-Chinese skill title failed with this (saved chats still have it)
  [/^A skill needs a name made of letters or digits\.$/, () => t('The skill had no name in Latin letters or digits (newer versions name it for you).')],
  [/^(?:kind must be "rule"(?: or "skill"|, "skill", "role" or "tool-note")|scope must be "user" or "project"|target must be a role or tool name.*|A (?:role|tool-note) lesson needs a target.*)$/, () => t('The suggestion was malformed.')],
]
const STORE_ERRORS: ErrRule[] = [
  [/^A skill named "([^"]+)" already exists \(([\s\S]+)\); rename this one first\.$/, (m) => t('A skill named “{name}” already exists ({path}); rename this one first.', { name: m[1]!, path: m[2]! })],
  [/^Not ready: needs (\d+) successful runs in different sessions \(has (\d+)\)\.$/, (m) => t('Not ready: it needs {n} chats that ended well (it has {has}).', { n: m[1]!, has: m[2]! })],
  [/^Only an active experience can be retired\.$/, () => t('Only a lesson in use can be retired.')],
  [/^The reason can be at most (\d+) characters\.$/, (m) => t('The reason is longer than {n} characters.', { n: m[1]! })],
  [/^([\s\S]+) was changed by hand; edit that file instead\.$/, (m) => t('{path} was changed by hand; edit that file instead.', { path: m[1]! })],
  [/^([\s\S]+) was changed by hand; it was left as is\.$/, (m) => t('{path} was changed by hand; it was left as is.', { path: m[1]! })],
  [/^Nothing to undo for this experience\.$/, () => t('Nothing to undo for this lesson.')],
  [/^No such experience\.$/, () => t('No such lesson.')],
  [/^No deleted experience with that id\.$/, () => t('No deleted lesson with that id.')],
  [/^Experience is full \((\d+)\)\.$/, (m) => t('Lessons are full ({n}).', { n: m[1]! })],
]
const applyErr = (rules: ErrRule[], s: string) => {
  for (const [re, f] of rules) {
    const m = re.exec(s)
    if (m) return f(m)
  }
  return undefined
}

/** a refused ProposeExperience call's output → why, in words (undefined for anything else) */
export function proposeErrorText(out: string | undefined): string | undefined {
  if (!out) return
  return applyErr(PROPOSE_ERRORS, out.trim())
}

/** any core experience error (Settings › Lessons, the API) in words; undefined when it is not one */
export function experienceErrorText(msg: string | undefined): string | undefined {
  if (!msg) return
  const s = msg.trim()
  return applyErr(PROPOSE_ERRORS, s) ?? applyErr(STORE_ERRORS, s)
}

/** ProposeExperience rows always put the title on its own line (≤2 lines), not only when narrow. */
export function proposeRowWraps(name: string | undefined): boolean {
  return name === 'ProposeExperience'
}

/** colour the outcome — yellow for a retired match, red when it was not saved / refused. */
export function proposeRowTone(status: string | undefined, output: string | undefined): '' | 'warn' | 'bad' {
  if (status === 'error') return 'bad'
  if (status !== 'done') return ''
  const v = parseProposeOutput(output)
  if (!v) return ''
  if (v.state === 'deleted') return 'bad'
  if (v.state === 'retired') return 'warn'
  return ''
}
