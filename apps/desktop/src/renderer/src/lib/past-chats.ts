/**
 * BL-183: read the PastChats tool's answers back into rows the transcript can show — a search as a short list of
 * chats (title, day, where, how many messages matched, a snippet), an opened chat as a short transcript (who said
 * what, where lines were left out). The tool's text is written for the model; these parsers only read it.
 */

export interface PastChatHitView {
  /** first 8 characters of the chat id */
  id: string
  title?: string
  day: string
  /** 'this folder', a folder path, or undefined when the search stayed in this folder */
  place?: string
  /** matching messages; 0 = only the title matched */
  matches: number
  /** words this chat has (only when no chat had all of them) */
  has?: string[]
  snippet?: string
  /** BL-187: from the recap line under a hit — files changed (first few) and commands run */
  done?: PastChatDoneView
}

/** BL-187: "changed a.ts, b.ts (+3 more) · ran 4 commands" read back */
export interface PastChatDoneView {
  changed: string[]
  /** files changed beyond the ones named */
  more: number
  commands: number
}

const DONE = /^(?:changed (.+?)(?: \(\+(\d+) more\))?)?(?:(?<=.) · )?(?:ran (\d+) commands?)?$/

/** the core's recap line (pastChatRecapLine) → files and commands; undefined when the line is something else */
export function parsePastChatDone(line: string): PastChatDoneView | undefined {
  const l = line.trim()
  if (!l || !(l.startsWith('changed ') || /^ran \d+ commands?$/.test(l))) return
  const m = DONE.exec(l)
  if (!m || (!m[1] && !m[3])) return
  return { changed: m[1] ? m[1].split(', ').filter(Boolean) : [], more: Number(m[2] ?? 0), commands: Number(m[3] ?? 0) }
}

export interface PastChatSearchView {
  kind: 'search'
  query: string
  /** 'here' = found in this folder; 'widened' = none here, these are from other folders; 'all' = every folder */
  where: 'here' | 'widened' | 'all'
  /** no chat had every word */
  partial: boolean
  hits: PastChatHitView[]
}

export type PastChatLineView = { who: 'user' | 'agent'; text: string } | { gap: number; at: 'before' | 'middle' | 'after' | 'not-remembered' }

export interface PastChatReadView {
  kind: 'read'
  id: string
  title?: string
  /** 'this folder' or the chat's folder */
  place: string
  started: string
  last?: string
  messages: number
  lines: PastChatLineView[]
  /** BL-187: "In that chat the agent changed … · ran N commands." (the first line after the head) */
  done?: PastChatDoneView
}

const HIT = /^- \[([0-9a-z-]{1,36})\] (?:"(.*)"|\(untitled\)) · (.+)$/i
const HEAD_FULL = /^(\d+) earlier chats? mentions? "(.*)"( in this folder| \(none in this folder; these are from other folders\))?:$/
const HEAD_PARTIAL = /^No earlier chat has all of "(.*)"; (\d+) have some of the words( in this folder| \(none in this folder; these are from other folders\))?:$/

/** a PastChats search answer → the chats it found; undefined for anything else (an error, an opened chat, no hits) */
export function parsePastChatSearch(output: string | undefined): PastChatSearchView | undefined {
  if (!output) return
  const lines = output.split('\n')
  const head = lines[0] ?? ''
  const full = HEAD_FULL.exec(head)
  const part = full ? undefined : HEAD_PARTIAL.exec(head)
  if (!full && !part) return
  const query = (full ? full[2] : part![1]) ?? ''
  const tail = (full ? full[3] : part![3]) ?? ''
  const where = tail.startsWith(' in this folder') ? 'here' : tail ? 'widened' : 'all'
  const hits: PastChatHitView[] = []
  for (const l of lines.slice(1)) {
    const m = HIT.exec(l)
    if (m) {
      const bits = m[3]!.split(' · ')
      const h: PastChatHitView = { id: m[1]!, ...(m[2] !== undefined ? { title: m[2] } : {}), day: bits.shift() ?? '', matches: 0 }
      for (const b of bits) {
        const mm = /^(\d+) matching messages?$/.exec(b)
        if (mm) h.matches = Number(mm[1])
        else if (b === 'title matches') h.matches = 0
        else if (b.startsWith('has: ')) h.has = b.slice(5).split(', ').filter(Boolean)
        else h.place = b
      }
      hits.push(h)
    } else if (l.startsWith('  ') && hits.length) {
      const h = hits[hits.length - 1]!
      // BL-186 put the recap line after the snippet
      const done = parsePastChatDone(l)
      if (done) {
        h.done = done
        continue
      }
      h.snippet = h.snippet ? `${h.snippet} ${l.trim()}` : l.trim()
    }
  }
  if (!hits.length) return
  return { kind: 'search', query, where, partial: !!part, hits }
}

const READ_HEAD = /^Chat \[([0-9a-z-]{1,36})\] (?:"(.*)"|\(untitled\)) · (.+) · started (\d{4}-\d\d-\d\d)(?:, last (\d{4}-\d\d-\d\d))? · (\d+) messages$/i
const GAP = /^… (\d+) (earlier |later )?lines left out …$/
/** BL-250: "… N not-remembered message(s) left out …" */
const GAP_NOT_REM = /^… (\d+) not-remembered messages? left out …$/

/** a PastChats `open` answer → the chat and its lines; undefined for anything else */
export function parsePastChatRead(output: string | undefined): PastChatReadView | undefined {
  if (!output) return
  const all = output.split('\n')
  const m = READ_HEAD.exec(all[0] ?? '')
  if (!m) return
  const body = all.slice(1)
  if (body.length && body[body.length - 1]!.startsWith('This is an earlier chat for reference')) body.pop()
  let done: PastChatDoneView | undefined
  const recap = body.length ? /^In that chat the agent (.+)\.$/.exec(body[0]!) : null
  if (recap) {
    done = parsePastChatDone(recap[1]!)
    if (done) body.shift()
  }
  const lines: PastChatLineView[] = []
  for (const l of body) {
    const nr = GAP_NOT_REM.exec(l)
    const g = nr ? null : GAP.exec(l)
    const who = /^(User|Agent): ?/.exec(l)
    if (nr) lines.push({ gap: Number(nr[1]), at: 'not-remembered' })
    else if (g) lines.push({ gap: Number(g[1]), at: g[2] === 'earlier ' ? 'before' : g[2] === 'later ' ? 'after' : 'middle' })
    else if (who) lines.push({ who: who[1] === 'User' ? 'user' : 'agent', text: l.slice(who[0].length) })
    else if (l === '(nothing was said in it yet)' || l === '(only not-remembered messages were in it)') continue
    else {
      // a message with several lines carries on until the next speaker
      const last = lines[lines.length - 1]
      if (last && 'who' in last) last.text += `\n${l}`
    }
  }
  return { kind: 'read', id: m[1]!, ...(m[2] !== undefined ? { title: m[2] } : {}), place: m[3]!, started: m[4]!, ...(m[5] ? { last: m[5] } : {}), messages: Number(m[6]), lines, ...(done ? { done } : {}) }
}

/** "(used Edit src/a.ts; Bash pnpm test)" at the end of an agent line → the text and the steps it took */
export function splitUsed(text: string): { text: string; used: string[] } {
  const m = /\s*\(used (.+)\)$/.exec(text)
  if (!m) return { text, used: [] }
  return { text: text.slice(0, m.index).trim(), used: m[1]!.split('; ').filter(Boolean) }
}

/** BL-187: one chat in a PastChats `recent` / `file` answer — its recap */
export interface PastChatSummaryView {
  id: string
  title?: string
  day: string
  /** 'this folder' or a folder path (only when the list spans every folder) */
  place?: string
  messages: number
  /** file look-back: successful edits of that file */
  edits?: number
  /** BL-188: of `edits`, shell commands (sed -i, mv, > file …) */
  commandEdits?: number
  asked?: string
  done?: PastChatDoneView
  outcome?: string
}

export interface PastChatListView {
  kind: 'recent' | 'file'
  /** the file asked about (file look-back) */
  file?: string
  where: 'here' | 'widened' | 'all'
  chats: PastChatSummaryView[]
}

const WHERE = '( in this folder| \\(none in this folder; these are from other folders\\))?'
const RECENT_HEAD = new RegExp(`^The latest (?:earlier chat|(\\d+) earlier chats)${WHERE}, newest first:$`)
const FILE_HEAD = new RegExp(`^(?:1 earlier chat|(\\d+) earlier chats) changed (.+?)${WHERE}, newest first:$`)
const SUMMARY = /^- \[([0-9a-z-]{1,36})\] (?:"(.*)"|\(untitled\)) · (.+)$/i

/** a PastChats `recent` or `file` answer → the chats and their recaps; undefined for anything else (incl. "none found") */
export function parsePastChatList(output: string | undefined): PastChatListView | undefined {
  if (!output) return
  const lines = output.split('\n')
  const head = lines[0] ?? ''
  const r = RECENT_HEAD.exec(head)
  const f = r ? undefined : FILE_HEAD.exec(head)
  if (!r && !f) return
  const tail = (r ? r[2] : f![3]) ?? ''
  const where = tail.startsWith(' in this folder') ? 'here' : tail ? 'widened' : 'all'
  const chats: PastChatSummaryView[] = []
  for (const l of lines.slice(1)) {
    const m = SUMMARY.exec(l)
    if (m) {
      const bits = m[3]!.split(' · ')
      const c: PastChatSummaryView = { id: m[1]!, ...(m[2] !== undefined ? { title: m[2] } : {}), day: bits.shift() ?? '', messages: 0 }
      for (const b of bits) {
        const mm = /^(\d+) messages?$/.exec(b)
        // BL-188: "3 edits of the file (1 by a command)" / "(by a command)" / "(all by commands)"
        const ee = /^(\d+) edits? of the file(?: \((?:(\d+) by (?:a command|commands)|by a command|all by commands)\))?$/.exec(b)
        if (mm) c.messages = Number(mm[1])
        else if (ee) {
          c.edits = Number(ee[1])
          if (ee[2]) c.commandEdits = Number(ee[2])
          else if (b.endsWith(' command)') || b.endsWith(' commands)')) c.commandEdits = c.edits
        }
        else c.place = b
      }
      chats.push(c)
      continue
    }
    const c = chats[chats.length - 1]
    if (!c || !l.startsWith('  ')) continue
    const t = l.slice(2)
    if (t.startsWith('asked: ')) c.asked = t.slice(7)
    else if (t.startsWith('last answer: ')) c.outcome = t.slice(13)
    else {
      const d = parsePastChatDone(t)
      if (d) c.done = d
    }
  }
  if (!chats.length) return
  return { kind: r ? 'recent' : 'file', ...(f ? { file: f[2]! } : {}), where, chats }
}

/**
 * BL-189: the full chat id for a past-chat card. The tool's text names chats by their first 8 characters; the app's chat
 * list has the full ids. A full id is taken as is; a prefix must match exactly one chat.
 */
export function resolvePastChatId(id: string, chats: ReadonlyArray<{ id: string }>): { id: string } | { error: 'missing' | 'ambiguous' } {
  const want = id.trim().toLowerCase()
  if (!want) return { error: 'missing' }
  const exact = chats.find((c) => c.id.toLowerCase() === want)
  if (exact) return { id: exact.id }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(want)) return { id }
  if (want.length < 4) return { error: 'missing' }
  const hits = chats.filter((c) => c.id.toLowerCase().startsWith(want))
  if (hits.length === 1) return { id: hits[0]!.id }
  return { error: hits.length ? 'ambiguous' : 'missing' }
}
