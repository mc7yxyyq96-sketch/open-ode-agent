// memory / lessons (experience) state of one session, moved out of the `createSession` closure.
// No behavior change: the code is the same, only the `let` variables became fields of one object.
import { createProjectMemoryTurn } from '../memory/project-auto'
import { diffMemorySnapshots, memorySnapshot, recordMemorySessionChange, type MemorySnapshot } from '../memory/session-diff'
import { statSync } from 'node:fs'
import os from 'node:os'
import type { AgentEvent } from '../events'
import { activeRulesFor, createProposeExperienceTool, experienceFile, experienceOutcomeOf, experienceReady, experienceRuns, loadExperience, noteExperienceUse, PROPOSE_EXPERIENCE_TOOL, recordExperienceOutcome, recordSuccessfulRun, retiredRulesFor, type ExperienceItem, type ExperienceStage } from '../experience'
import { createPastChatsTool, createRecallTool, createRememberTool, loadMemories, memoriesFor, memoryFile, NO_REMEMBER, PAST_CHATS_TOOL, promptMemories, readProfile, RECALL_TOOL, REMEMBER_TOOL, suggestMemories, type MemoryItem, type MemorySpace } from '../memory'
import { type LessonNoticeEntry, withLessonNotice, withLessonsRecorded, type SessionStore } from '../session/store'
import type { AgentTool, ToolRegistry } from '../tools'
import type { SessionOptions } from './types'

/** lessons in the prompt that changed since it was built */
export type ExpChange = { id: string; title: string; change: 'retired' | 'deleted' | 'edited' | 'approved' | 'removed' }
export type MemChange = { id: string; text: string; scope: 'user' | 'project'; change: 'added' | 'edited' | 'forgotten' | 'removed' }
type NoticeInput = LessonNoticeEntry extends infer E ? (E extends LessonNoticeEntry ? Omit<E, 'index' | 'at'> : never) : never

const stampOf = (file: string) => {
  try {
    const st = statSync(file)
    return `${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return 'none'
  }
}
// Pins and reviews do not change updatedAt. Usage alone (an explicit Recall)
// should only affect the next turn, never interrupt a run with a notice.
const memoryKey = (m: MemoryItem) => JSON.stringify([m.text, m.scope, m.tags, m.pinned, m.source, m.reviewedAt, m.updatedAt])
// order-free: relevance ranking may reorder the same lessons without making the prompt stale
const expKey = (items: ExperienceItem[]) => items.map((m) => `${m.id}:${m.updatedAt}`).sort().join('|')

export interface LearnDeps {
  o: SessionOptions
  id: string
  store: SessionStore
  registry: ToolRegistry
}

/**
 * ..202: long-term memory and the experience store for one session.
 * Memory / lessons can be switched for this chat while a turn runs (`setLearning`); the switch is applied before the
 * agent's next step. Project memories belong to the main checkout, also from a worktree.
 */
export function createLearning({ o, id, store, registry }: LearnDeps) {
  const memoryAllowed = !o.agentPreamble
  let memWanted = !!o.memory
  const expAllowed = true
  let expWanted = o.experience !== false && expAllowed
  let memoryOn = memWanted && memoryAllowed
  const memHome = o.home ?? os.homedir()
  const memProject = o.worktree?.root ?? o.cwd
  const projectTurn = createProjectMemoryTurn(o.cwd, memProject)
  /** memory.json at turn start, compared at turn end for the per-chat change log */
  let turnSnapshot: MemorySnapshot | undefined
  const memSpace: MemorySpace | undefined = 'coding'
  /** the memory / lesson tools this session registered itself (hidden from the model while switched off) */
  const memToolNames = new Set<string>()
  const expToolNames = new Set<string>()
  let memoryQuery = ''
  /** memories in the prompt now (id → text/scope), every memory id that applied, and memory.json's stamp when it was built */
  let memShownMap = new Map<string, { text: string; scope: 'user' | 'project' }>()
  let memAllKeys = new Map<string, string>()
  const memoriesChanged = (items: MemoryItem[]) => items.length !== memAllKeys.size || items.some((m) => memAllKeys.get(m.id) !== memoryKey(m))
  const select = (items: MemoryItem[]) => promptMemories(items, undefined, memoryQuery)
  let memStamp = ''
  const memFileStamp = () => stampOf(memoryFile(memHome))
  // experience store (lessons staged during a turn become evidence only when it ends well)
  let experienceOn = memoryOn && expWanted
  const expStage: ExperienceStage = { proposals: [] }
  /** a memory / lessons switch asked for while a turn runs, applied before the next step */
  let learnSwitchPending = false
  /** the user's profile document (every chat and bot while memory is on) */
  const profileText = () => (memoryOn ? readProfile(memHome).text : '')
  let profileShown = ''
  const memoryItems = () => (memoryOn ? memoriesFor(memHome, memProject, memSpace) : [])
  /** what lessons are ranked against: the chat's title and its latest user messages */
  const relevanceQuery = () => {
    try {
      const s = store.get(id)
      const users = (s?.messages ?? []).filter((m) => m.role === 'user').slice(-3)
      const text = users.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p: any) => (p.type === 'text' ? p.text : '')).join(' '))).join('\n')
      return `${s?.meta.title ?? ''}\n${text}`.slice(-4000)
    } catch {
      return ''
    }
  }
  const experienceRules = () => (experienceOn ? activeRulesFor(memHome, memProject, { query: relevanceQuery() }) : [])
  let expShown = ''
  // retired rules with a reason are named in the prompt so the agent doesn't bring them back
  const experienceRetired = () => (experienceOn ? retiredRulesFor(memHome, memProject) : [])
  /** the retired/deleted list also changes when only a reason is added */
  const expRetiredKey = (items: ReturnType<typeof experienceRetired>) => items.map((m) => `${m.id}:${m.updatedAt}:${m.why.reason ?? ''}`).join('|')
  let expRetiredShown = ''
  /** rules in the prompt now (id → title, updatedAt) and the experience file's stamp when it was built */
  let expShownRules = new Map<string, { title: string; updatedAt: string }>()
  let expStamp = ''
  const expFileStamp = () => stampOf(experienceFile(memHome))
  /** active rules this turn's prompt carried (their outcome is noted at the end); follows a mid-turn refresh */
  let turnRules: string[] = []

  const registerTools = () => {
    const add = (names: Set<string>, t: AgentTool) => {
      if (registry.get(t.name)) return
      registry.register(t)
      names.add(t.name)
    }
    if (!memoryOn) return
    if (!registry.get(REMEMBER_TOOL)) add(memToolNames, createRememberTool({ home: memHome, cwd: memProject, sessionId: id, ...(memSpace ? { space: memSpace } : {}) }))
    // Recall searches every memory that applies here (the prompt shows only pinned + most useful when there are many)
    if (!registry.get(RECALL_TOOL)) add(memToolNames, createRecallTool({ home: memHome, cwd: memProject, ...(memSpace ? { space: memSpace } : {}) }))
    // episodic recall over earlier chats (top-level chats only; this chat and memory-off chats are left out)
    if (o.pastChats !== false && !registry.get(PAST_CHATS_TOOL)) add(memToolNames, createPastChatsTool({ store, cwd: memProject, sessionId: id }))
    // lessons follow memory
    if (experienceOn && !registry.get(PROPOSE_EXPERIENCE_TOOL)) add(expToolNames, createProposeExperienceTool({ stage: expStage, home: memHome, cwd: memProject }))
  }
  registerTools()
  const autoLearnOn = () => memoryOn && o.memoryAutoLearn !== false
  let projectTurnAllowed = false

  function experienceChanges(): { items: ExpChange[]; added: string[] } | undefined {
    if (!experienceOn || expFileStamp() === expStamp) return
    const rules = experienceRules()
    const retired = experienceRetired()
    if (expKey(rules) === expShown && expRetiredKey(retired) === expRetiredShown) {
      expStamp = expFileStamp()
      return
    }
    const before = expShownRules
    const d = loadExperience(memHome)
    const items: ExpChange[] = []
    for (const [rid, r] of before) {
      const now = rules.find((x) => x.id === rid)
      if (now) {
        if (now.updatedAt !== r.updatedAt) items.push({ id: rid, title: now.title, change: 'edited' })
        continue
      }
      const item = d.items.find((x) => x.id === rid)
      items.push({ id: rid, title: r.title, change: !item ? (d.tombstones.some((t) => t.id === rid) ? 'deleted' : 'removed') : item.status === 'retired' ? 'retired' : 'removed' })
    }
    const added = rules.filter((x) => !before.has(x.id))
    for (const a of added) items.push({ id: a.id, title: a.title, change: 'approved' })
    return { items, added: added.map((a) => a.id) }
  }

  /**
   * memories the user added / edited / forgot (app, phone, terminal, another chat) since the prompt was built.
   * Only what changes the prompt counts; memories this chat's own Remember saved are left out (the agent already knows
   * them; they join the prompt at the next message as before), so they never force a mid-turn rebuild.
   */
  function memoryChanges(): MemChange[] | undefined {
    if (!memoryOn) return
    const stamp = memFileStamp()
    if (stamp === memStamp) return
    memStamp = stamp
    let items: MemoryItem[]
    try {
      items = memoryItems()
    } catch {
      return
    }
    if (!memoriesChanged(items)) return
    const short = (t: string) => {
      const one = t.replace(/\s+/g, ' ').trim()
      return one.length > 160 ? `${one.slice(0, 159)}…` : one
    }
    const own = (m: MemoryItem) => m.source === 'agent' && m.sessionId === id
    const byId = new Map(items.map((m) => [m.id, m]))
    const shownNow = select(items).shown
    const out: MemChange[] = []
    let everywhere: Set<string> | undefined
    for (const [mid, was] of memShownMap) {
      const now = byId.get(mid)
      if (!now) {
        everywhere ??= new Set(loadMemories(memHome).map((m) => m.id))
        out.push({ id: mid, text: short(was.text), scope: was.scope, change: everywhere.has(mid) ? 'removed' : 'forgotten' })
      } else if (now.text !== was.text || now.scope !== was.scope || (memAllKeys.get(mid) !== memoryKey(now) && !shownNow.includes(now))) out.push({ id: mid, text: short(now.text), scope: now.scope, change: 'edited' })
    }
    for (const m of shownNow) {
      if (memShownMap.has(m.id)) continue
      const before = memAllKeys.get(m.id)
      if (before === undefined && !own(m)) out.push({ id: m.id, text: short(m.text), scope: m.scope, change: 'added' })
      else if (before !== undefined && before !== memoryKey(m)) out.push({ id: m.id, text: short(m.text), scope: m.scope, change: 'edited' })
    }
    return out
  }

  /** keep a retired / changed-lesson row with the chat so reopening it shows it where it happened; and the memories-changed / switched rows */
  function saveLessonNotice(n: NoticeInput) {
    try {
      const cur = store.get(id)
      if (cur) store.updateMeta(id, { lessonNotices: withLessonNotice(cur.meta.lessonNotices, { index: cur.messages.length, at: new Date().toISOString(), ...n } as LessonNoticeEntry) })
    } catch {
      /* the row still shows live */
    }
  }

  /**
   * apply a memory / lessons switch asked for with `setLearning` (undefined = nothing moved). Tools are added the
   * first time memory / lessons come on; switched off they stay registered but are hidden from the model and refused.
   */
  function applySwitch(): { changed: Array<'memory' | 'experience'> } | undefined {
    if (!learnSwitchPending) return
    learnSwitchPending = false
    const mem = memWanted && memoryAllowed
    const exp = mem && expWanted
    const changed: Array<'memory' | 'experience'> = []
    if (mem !== memoryOn) changed.push('memory')
    if (exp !== experienceOn) changed.push('experience')
    memoryOn = mem
    experienceOn = exp
    if (!changed.length) return
    registerTools()
    if (!memoryOn) {
      memoryQuery = ''
      memShownMap.clear()
      memAllKeys.clear()
    }
    if (!experienceOn) expShownRules = new Map()
    return { changed }
  }

  return {
    get memoryOn() {
      return memoryOn
    },
    get experienceOn() {
      return experienceOn
    },
    /** value shown to clients: the pending switch if one is waiting */
    get memory() {
      return learnSwitchPending ? memWanted && memoryAllowed : memoryOn
    },
    get experience() {
      return learnSwitchPending ? memWanted && memoryAllowed && expWanted : experienceOn
    },
    get pending() {
      return learnSwitchPending
    },
    /** a learning tool this session added that is switched off right now */
    toolOff: (name: string) => (!memoryOn && memToolNames.has(name)) || (!experienceOn && expToolNames.has(name)),
    autoLearnOn,
    applySwitch,
    /** user asked to switch memory / lessons for this chat (applied right away by the caller when idle) */
    want(next: { memory?: boolean; experience?: boolean }) {
      if (next.memory !== undefined) memWanted = next.memory
      if (next.experience !== undefined) expWanted = next.experience && expAllowed
      learnSwitchPending = true
    },
    /** what the system prompt is built from; remembers what was shown so later changes can be diffed */
    capture() {
      if (memoryOn) memStamp = memFileStamp()
      const all = memoryItems()
      const items = select(all)
      memShownMap = new Map(items.shown.map((m) => [m.id, { text: m.text, scope: m.scope }]))
      memAllKeys = new Map(all.map((m) => [m.id, memoryKey(m)]))
      if (experienceOn) expStamp = expFileStamp()
      const rules = experienceRules()
      expShown = expKey(rules)
      expShownRules = new Map(rules.map((r) => [r.id, { title: r.title, updatedAt: r.updatedAt }]))
      const retired = experienceRetired()
      expRetiredShown = expRetiredKey(retired)
      profileShown = profileText()
      return { items, rules, retired, profile: profileShown }
    },
    /** Rank against this user request before the first model call. Never use
     * tool output, hidden reminders or compressed history as the query. */
    promptStale(text = '') {
      memoryQuery = memoryOn && !NO_REMEMBER.test(text) ? (text.length > 1024 ? `${text.slice(0, 512)} ${text.slice(-512)}` : text) : ''
      if (memoryOn) {
        const items = memoryItems()
        if (memoriesChanged(items) || profileText() !== profileShown) return true
        if (items.length > memShownMap.size && select(items).shown.some((m) => !memShownMap.has(m.id))) return true
      }
      return experienceOn && (expKey(experienceRules()) !== expShown || expRetiredKey(experienceRetired()) !== expRetiredShown)
    },
    /** start of a turn: staged lessons are cleared and the rules the prompt carries are noted as used */
    startTurn() {
      projectTurn.reset()
      projectTurnAllowed = autoLearnOn() && !o.agentPreamble
      try {
        turnSnapshot = memoryAllowed && (memoryOn || projectTurnAllowed) ? memorySnapshot(memHome) : undefined
      } catch {
        turnSnapshot = undefined
      }
      expStage.proposals = []
      turnRules = experienceOn ? [...expShownRules.keys()] : []
      if (experienceOn && expShown) {
        try {
          noteExperienceUse(memHome, expShown.split('|').map((k) => k.slice(0, k.indexOf(':'))), id)
        } catch {
          /* attribution is best effort */
        }
      }
    },
    /**
     * lessons or memories changed while a turn runs (the user retired / deleted / edited / approved a lesson,
     * or added / edited / forgot a memory, in the app, the phone or the terminal): the prompt is rebuilt once before the
     * next step (`rebuild`), so the agent follows the new set right away instead of at the next message. Cheap when
     * nothing changed (one stat each of experience.json and memory.json).
     */
    *refresh(rebuild: () => void): Generator<AgentEvent> {
      const sw = applySwitch()
      // a part that was just switched is rebuilt as a whole (no per-item diff against a prompt that didn't have it)
      const mem = sw?.changed.includes('memory') ? undefined : memoryChanges()
      const exp = sw?.changed.includes('experience') ? undefined : experienceChanges()
      if (!sw && !mem?.length && !exp) return
      rebuild()
      if (sw) {
        if (!experienceOn) {
          // lessons switched off: the rules in use aren't blamed for how this chat ends, staged proposals are dropped
          turnRules = []
          expStage.proposals = []
        } else if (sw.changed.includes('experience')) {
          turnRules = [...expShownRules.keys()]
          if (turnRules.length) {
            try {
              noteExperienceUse(memHome, turnRules, id)
            } catch {
              /* attribution is best effort */
            }
          }
        }
        const ev = { memory: memoryOn, experience: experienceOn, changed: [...sw.changed], memories: memoryOn ? memShownMap.size : 0, lessons: experienceOn ? expShownRules.size : 0 }
        saveLessonNotice({ type: 'switched', ...ev })
        yield { type: 'learning.switched', ...ev }
      }
      if (exp) {
        turnRules = [...expShownRules.keys()]
        if (exp.added.length) {
          try {
            noteExperienceUse(memHome, exp.added, id)
          } catch {
            /* attribution is best effort */
          }
        }
      }
      if (mem?.length) {
        saveLessonNotice({ type: 'memory', items: mem.map((i) => ({ ...i })) })
        yield { type: 'memory.refreshed', items: mem }
      }
      if (exp?.items.length) {
        saveLessonNotice({ type: 'refreshed', items: exp.items })
        yield { type: 'experience.refreshed', items: exp.items }
      }
    },
    /** events a finished turn adds (lessons recorded / retired, memory suggestions); called for every event, acts on `done` */
    *afterEvent(e: AgentEvent, c: { turnError: boolean; text: string; remember: boolean }): Generator<AgentEvent> {
      projectTurnAllowed = projectTurnAllowed && autoLearnOn() && c.remember
      if (projectTurnAllowed) projectTurn.observe(e)
      if (e.type === 'done') memoryQuery = ''
      if (e.type === 'done' && projectTurnAllowed && !NO_REMEMBER.test(c.text)) {
        try {
          projectTurn.finish(memHome, { text: c.text, sessionId: id, reason: e.reason, hadError: c.turnError })
        } catch {
          /* Automatic memory is best effort and never fails the turn. */
        }
      }
      if (e.type === 'done' && turnSnapshot) {
        const before = turnSnapshot
        turnSnapshot = undefined
        try {
          recordMemorySessionChange(memHome, { sessionId: id, project: memProject, diff: diffMemorySnapshots(before, memorySnapshot(memHome)) })
        } catch {
          /* the change log is best effort */
        }
      }
      if (e.type === 'done' && experienceOn && expStage.proposals.length) {
        const staged = expStage.proposals.splice(0)
        if (e.reason === 'stop' && !c.turnError) {
          try {
            const rec = recordSuccessfulRun(memHome, { sessionId: id, cwd: memProject, proposals: staged })
            const items = rec.filter((r) => !r.repeat).map((r) => ({ id: r.item.id, kind: r.item.kind, title: r.item.title, status: r.item.status, runs: experienceRuns(r.item), ready: experienceReady(r.item), created: r.created }))
            if (items.length) {
              // keep the chip with the chat so reopening it (computer or phone) shows it where the turn ended
              try {
                const cur = store.get(id)
                if (cur) store.updateMeta(id, { lessonsRecorded: withLessonsRecorded(cur.meta.lessonsRecorded, { index: cur.messages.length, at: new Date().toISOString(), items }) })
              } catch {
                /* the chip still shows live */
              }
              yield { type: 'experience.recorded', items }
            }
          } catch {
            /* a broken experience file never fails the turn */
          }
        }
      }
      if (e.type === 'done' && turnRules.length) {
        const outcome = experienceOutcomeOf(e.reason, c.turnError)
        if (outcome) {
          try {
            const retired = recordExperienceOutcome(memHome, { sessionId: id, ids: turnRules, ok: outcome.ok, ...(outcome.reason ? { reason: outcome.reason } : {}), autoRetire: (typeof o.experienceAutoRetire === 'function' ? o.experienceAutoRetire() : o.experienceAutoRetire) !== false })
            if (retired.length) {
              const items = retired.map((r) => ({ id: r.id, kind: r.kind, title: r.title, failed: r.failed, ok: r.ok, reason: r.reason }))
              saveLessonNotice({ type: 'retired', items })
              yield { type: 'experience.retired', items }
            }
          } catch {
            /* a broken experience file never fails the turn */
          }
        }
      }
      if (e.type === 'done' && autoLearnOn() && c.remember && e.reason === 'stop' && !c.turnError && c.text.trim()) {
        try {
          const found = suggestMemories(memHome, { message: c.text, cwd: memProject, sessionId: id, ...(memSpace ? { space: memSpace } : {}) })
          if (found.length)
            yield {
              type: 'memory.suggested',
              items: found.map((f) => ({ id: f.candidate.id, text: f.candidate.text, scope: f.candidate.scope, kind: f.candidate.kind, confidence: f.candidate.confidence, seen: f.candidate.seen, created: f.created })),
            }
        } catch {
          /* a broken memory file never fails the turn */
        }
      }
    },
  }
}
export type Learning = ReturnType<typeof createLearning>
