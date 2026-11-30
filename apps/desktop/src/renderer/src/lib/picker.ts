/**
 * Pure logic for the composer's inline pickers: `/` commands and `@` file mentions.
 * Kept free of React so it can be unit-tested (apps/desktop/test/picker.test.ts).
 */
import { fuzzy } from './fuzzy'

export interface SlashOption {
  value: string
  label: string
  description?: string
}

export interface SlashCommand {
  /** without the leading slash */
  name: string
  description: string
  kind: 'builtin' | 'skill'
  /** shown after the name, e.g. `[focus]` */
  args?: string
  /** a fixed set of arguments, offered in a second step (`/mode ` → Ask, Plan, …) */
  options?: SlashOption[]
  disabled?: boolean
  /** a second name that runs the same command, e.g. the Chinese `复盘` for `refine` (lib/command-names.ts); the menu shows it */
  alias?: string
  /** extra filter keys that are not shown, e.g. pinyin for the alias, so the menu filters while an IME composes */
  keys?: string[]
}

/** The name the menu shows and inserts: the alias when there is one. */
export const shownName = (c: Pick<SlashCommand, 'name' | 'alias'>) => c.alias || c.name
/** The command typed as `name` (its own name or its alias). */
export const findCommand = (commands: SlashCommand[], name: string) => commands.find((c) => c.name === name) ?? commands.find((c) => c.alias === name)

// command names: letters of any script (so `/复盘` works), digits and `_ : . -`
const NAME = String.raw`[\p{L}\p{N}_:.\-]`
const CMD_RE = new RegExp(`^\\/(${NAME}*)$`, 'u')
// while an IME composes, the draft holds raw pinyin, which some IMEs split with ' or spaces (`/fu'pan`)
const CMD_COMPOSING_RE = new RegExp(`^\\/(${NAME}[\\p{L}\\p{N}_:.\\-' ]*|)$`, 'u')
const OPT_RE = new RegExp(`^\\/(${NAME}+)[ \\t]+(\\S*)$`, 'u')
const SLASH_RE = new RegExp(`^\\/(${NAME}+)(?:\\s+([\\s\\S]*))?$`, 'u')

export type Trigger =
  | { kind: 'command'; query: string; start: number; end: number }
  | { kind: 'option'; command: string; query: string; start: number; end: number }
  | { kind: 'mention'; query: string; start: number; end: number }

/** Characters after the caret that still belong to the token being typed. */
const tokenTail = (text: string, caret: number) => /^\S*/.exec(text.slice(caret))![0].length

/**
 * What the user is typing at `caret`, if it should open a picker:
 * - `/que` at the very start of the message → command
 * - `/mode pl` (a command with options, one argument, caret in it) → option
 * - `@pa` after whitespace or at the start → mention
 */
export function findTrigger(text: string, caret: number, commands: SlashCommand[] = [], o: { composing?: boolean } = {}): Trigger | null {
  const before = text.slice(0, caret)
  let m = CMD_RE.exec(before)
  if (m) return { kind: 'command', query: m[1]!, start: 0, end: caret + tokenTail(text, caret) }
  if (o.composing) {
    m = CMD_COMPOSING_RE.exec(before)
    if (m) return { kind: 'command', query: m[1]!.replace(/[' ]/g, ''), start: 0, end: text.length }
  }
  m = OPT_RE.exec(before)
  if (m) {
    const cmd = findCommand(commands, m[1]!)
    if (cmd?.options?.length) {
      const start = caret - m[2]!.length
      return { kind: 'option', command: cmd.name, query: m[2]!, start, end: caret + tokenTail(text, caret) }
    }
  }
  m = /(^|\s)@([^\s@]*)$/.exec(before)
  if (m) {
    const start = caret - m[2]!.length - 1
    return { kind: 'mention', query: m[2]!, start, end: caret + tokenTail(text, caret) }
  }
  return null
}

/** Replace the trigger's token with `insert`; returns the new text and caret. */
export function applyPick(text: string, t: Trigger, insert: string, trailingSpace = true): { text: string; caret: number } {
  const after = text.slice(t.end)
  const sep = trailingSpace && !/^\s/.test(after) ? ' ' : ''
  const next = text.slice(0, t.start) + insert + sep + after
  return { text: next, caret: t.start + insert.length + (trailingSpace ? 1 : 0) }
}

export interface Ranked<T> {
  item: T
  /** matched character indexes in the displayed label */
  hits: number[]
}

/** Commands sorted by fuzzy score on the shown name, the other name and the hidden keys (description as a weaker fallback); builtins first when empty. Hits index the shown name. */
export function rankCommands(commands: SlashCommand[], q: string): Ranked<SlashCommand>[] {
  const avail = commands.filter((c) => !c.disabled)
  if (!q) return [...avail].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'builtin' ? -1 : 1)).map((item) => ({ item, hits: [] }))
  return avail
    .map((item) => {
      const n = fuzzy(q, shownName(item))
      const other = item.alias ? fuzzy(q, item.name) : null
      const key = Math.max(-Infinity, ...(item.keys ?? []).map((k) => fuzzy(q, k)?.score ?? -Infinity))
      const d = fuzzy(q, item.description)
      const s = Math.max(n?.score ?? -Infinity, other?.score ?? -Infinity, key - 1, (d?.score ?? -Infinity) - 8)
      return { item, hits: n?.hits ?? [], s }
    })
    .filter((r) => r.s > -Infinity)
    .sort((a, b) => b.s - a.s)
    .map(({ item, hits }) => ({ item, hits }))
}

export function rankOptions(options: SlashOption[], q: string): Ranked<SlashOption>[] {
  if (!q) return options.map((item) => ({ item, hits: [] }))
  return options
    .map((item) => {
      const l = fuzzy(q, item.label)
      const v = fuzzy(q, item.value)
      const s = Math.max(l?.score ?? -Infinity, v?.score ?? -Infinity)
      return { item, hits: l?.hits ?? [], s }
    })
    .filter((r) => r.s > -Infinity)
    .sort((a, b) => b.s - a.s)
    .map(({ item, hits }) => ({ item, hits }))
}

export interface PathEntry {
  /** workspace-relative; folders end with `/` */
  path: string
  dir: boolean
}

const depth = (p: string) => p.replace(/\/$/, '').split('/').length
const base = (p: string) => {
  const t = p.replace(/\/$/, '')
  return t.slice(t.lastIndexOf('/') + 1)
}

/**
 * Rank workspace paths for an `@` query. Hits are indexes into `path`.
 * - empty query: the top level (folders first), then shallow files
 * - query with `/`: fuzzy over the whole path, restricted to the typed folder prefix when it is an exact folder
 * - otherwise: the file/folder name counts most, the full path is a fallback
 */
export function rankPaths(entries: PathEntry[], q: string, limit = 50): Ranked<PathEntry>[] {
  if (!q) {
    return [...entries]
      .sort((a, b) => depth(a.path) - depth(b.path) || Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path))
      .slice(0, limit)
      .map((item) => ({ item, hits: [] }))
  }
  const slash = q.lastIndexOf('/')
  const prefix = slash >= 0 ? q.slice(0, slash + 1) : ''
  const exactDir = prefix && entries.some((e) => e.dir && e.path === prefix)
  const out: (Ranked<PathEntry> & { s: number })[] = []
  for (const item of entries) {
    const p = item.path
    if (exactDir) {
      if (!p.startsWith(prefix) || p === prefix) continue
      // only direct children while browsing a folder with an empty remainder
      const rest = q.slice(slash + 1)
      if (!rest && depth(p) !== depth(prefix) + 1) continue
      const m = rest ? fuzzy(rest, p.slice(prefix.length)) : { score: 0, hits: [] }
      if (!m) continue
      out.push({ item, hits: m.hits.map((i) => i + prefix.length), s: m.score - depth(p) * 0.5 + (item.dir ? 0.5 : 0) })
      continue
    }
    const full = fuzzy(q, p)
    if (!full) continue
    let s = full.score
    let hits = full.hits
    if (slash < 0) {
      const b = base(p)
      const bm = fuzzy(q, b)
      if (bm) {
        const off = p.replace(/\/$/, '').length - b.length
        const bs = bm.score + 12 + (b.toLowerCase().startsWith(q.toLowerCase()) ? 8 : 0)
        if (bs >= s) {
          s = bs
          hits = bm.hits.map((i) => i + off)
        }
      }
    }
    out.push({ item, hits, s: s - depth(p) * 0.3 - p.length * 0.01 })
  }
  return out
    .sort((a, b) => b.s - a.s || a.item.path.localeCompare(b.item.path))
    .slice(0, limit)
    .map(({ item, hits }) => ({ item, hits }))
}

export type SlashAction =
  | { kind: 'compact'; instructions?: string }
  | { kind: 'refine'; note?: string }
  | { kind: 'optimize'; target?: string } // opens Self-improvement → Optimize
  | { kind: 'evolve' } // opens Self-improvement → Harness evolution
  | { kind: 'mode'; value: string }
  | { kind: 'model'; value: string }
  | { kind: 'think'; value: string }
  | { kind: 'new' }
  | { kind: 'goal'; objective: string }
  | { kind: 'skill'; name: string; rest: string }
  | { kind: 'preset'; name: string } // 预设: opens the panel (with that preset picked)
  | { kind: 'unknown-option'; command: string; arg: string }

/**
 * Interpret a message that starts with `/` when it is sent. Returns null for text that isn't a known
 * command (so `/etc/hosts is broken` is sent as a normal message).
 */
export function parseSlash(text: string, commands: SlashCommand[]): SlashAction | null {
  const m = SLASH_RE.exec(text.trim())
  if (!m) return null
  const arg = (m[2] ?? '').trim()
  const cmd = findCommand(commands, m[1]!)
  if (!cmd || cmd.disabled) return null
  const name = cmd.name
  if (cmd.kind === 'skill') return { kind: 'skill', name, rest: arg }
  if (name === 'compact') return { kind: 'compact', ...(arg ? { instructions: arg } : {}) }
  if (name === 'refine') return { kind: 'refine', ...(arg ? { note: arg } : {}) }
  if (name === 'optimize') {
    const target = /^(skill|role):[\w.-]+$/.test(arg.split(/\s+/)[0] ?? '') ? arg.split(/\s+/)[0] : undefined
    return { kind: 'optimize', ...(target ? { target } : {}) }
  }
  if (name === 'evolve') return { kind: 'evolve' }
  if (name === 'new') return { kind: 'new' }
  if (name === 'goal') return { kind: 'goal', objective: arg }
  if (name === 'preset') return { kind: 'preset', name: arg }
  if (name === 'mode' || name === 'model' || name === 'think') {
    const a = arg.toLowerCase()
    const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '')
    const opt = cmd.options?.find((o) => o.value.toLowerCase() === a || norm(o.label) === norm(arg) || norm(o.value) === norm(arg))
    if (!opt) return { kind: 'unknown-option', command: name, arg }
    return { kind: name, value: opt.value }
  }
  return null
}

/** The prompt actually sent for `/skill-name rest`. */
export const skillPrompt = (name: string, rest: string) => (rest ? `Use the ${name} skill: ${rest}` : `Use the ${name} skill.`)

/** Builtin slash commands for the current session. */
export function builtinCommands(o: { modes: SlashOption[]; models: SlashOption[]; thinking?: SlashOption[]; canCompact: boolean; canNew: boolean; canGoal?: boolean; canBestOf?: boolean; canRefine?: boolean; canOptimize?: boolean; canEvolve?: boolean }): SlashCommand[] {
  return [
    { name: 'compact', kind: 'builtin', args: '[focus]', description: 'Summarize the conversation to free up context', disabled: !o.canCompact },
    { name: 'refine', kind: 'builtin', args: '[focus]', description: 'Review this chat (masked first) and suggest up to 3 lessons', disabled: !o.canRefine },
    { name: 'optimize', kind: 'builtin', args: '[skill:name]', description: 'Improve a skill or role on your evaluation tasks (estimate first, you approve the result)', disabled: o.canOptimize === false },
    { name: 'evolve', kind: 'builtin', description: 'Evolve the harness offline (experimental; you adopt the result)', disabled: o.canEvolve === false },
    { name: 'mode', kind: 'builtin', args: '<mode>', description: 'Switch permission mode', options: o.modes, disabled: !o.modes.length },
    { name: 'model', kind: 'builtin', args: '<model>', description: 'Switch model', options: o.models, disabled: !o.models.length },
    { name: 'think', kind: 'builtin', args: '<level>', description: 'Set how hard the model thinks', options: o.thinking ?? [], disabled: !o.thinking?.length },
    { name: 'new', kind: 'builtin', description: 'Start a new session in this folder', disabled: !o.canNew },
    { name: 'goal', kind: 'builtin', args: '[objective]', description: 'Work until acceptance criteria are verified', disabled: !o.canGoal },
    { name: 'preset', kind: 'builtin', args: '[name]', description: 'Pick, switch or save a preset (model, mode, instructions, tools, effort)' },
  ]
}
