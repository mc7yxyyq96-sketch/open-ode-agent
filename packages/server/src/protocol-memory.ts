// memory, experience, instructions, spend limit, reply language (BL-342: split out of protocol.ts; types only, re-exported by protocol.ts)
import type { SpendLimitSettings, SpendLimitStatus, MemoryUndoSummary } from '@ode/core'
export type { MemoryMarkdownExport, MemoryImportBody, MemoryImportResponse } from './protocol-memory-transfer'

/** BL-082: one saved memory; `active` = it reaches sessions in the asked-about folder */
export interface MemoryEntry {
  id: string
  text: string
  scope: 'user' | 'project'
  project?: string
  space?: 'assistant' | 'coding' // BL-MODE-7: only Assistant (life memory) / only Coding chats see it; none = both
  /** `learned`: the user accepted a suggestion (BL-115a) */
  source: 'agent' | 'user' | 'learned'
  sessionId?: string
  createdAt: string
  updatedAt?: string
  active?: boolean
  /** BL-115a */
  pinned?: boolean
  tags?: string[]
  uses?: number
  lastUsedAt?: string
}

/** BL-115a: a memory suggested from what the user said; used only after the user accepts it */
export interface MemoryCandidateEntry {
  id: string
  text: string
  scope: 'user' | 'project'
  project?: string
  space?: 'assistant' | 'coding'
  kind: 'preference' | 'fact'
  confidence: number
  seen: number
  quote: string
  sessionId?: string
  createdAt: string
  updatedAt?: string
  active?: boolean
}

/** BL-186: a recap of one earlier chat, built from its messages without a model call */
export interface PastChatRecapEntry {
  /** first thing the user asked (clipped, secrets hidden) */
  asked?: string
  /** the agent's last answer (clipped) */
  outcome?: string
  /** files changed by successful edits or shell commands that clearly change files (relative to the chat's folder when inside it), first few */
  changed: string[]
  changedCount: number
  /** BL-188: how many of the changed files were changed only by shell commands (sed -i, mv, > file …) */
  byCommand?: number
  commands: number
  toolCalls: number
  messages: number
}

/** BL-186: GET /api/memory/past-chats/recent?cwd=&scope=&limit=&file=&exclude= (BL-187: a chat id to leave out) — the latest earlier chats (or the ones that changed `file`) with recaps */
export interface PastChatsRecentResponse {
  /** memory and memory.pastChats are on (the agent has the tool) */
  enabled: boolean
  chats: Array<{ id: string; title?: string; cwd: string; when: string; here: boolean; recap: PastChatRecapEntry; /** with ?file: successful edits of that file (BL-188: shell commands included) */ edits?: number; /** BL-188: of `edits`, shell commands */ commandEdits?: number }>
  scope: 'here' | 'all'
  widened: boolean
  /** chats read (newest first, capped) */
  scanned: number
  /** with ?file: the file as asked */
  file?: string
}

/** BL-182: GET /api/memory/past-chats?q=&cwd=&scope=here|all&exclude= (BL-188: a chat id left out of hits and counts) — what the PastChats tool finds */
export interface PastChatsResponse {
  /** memory and memory.pastChats are on (the agent has the tool) */
  enabled: boolean
  hits: Array<{ id: string; title?: string; cwd: string; when: string; snippet?: string; matchCount: number; here: boolean; matched: string[]; /** BL-186 */ recap?: PastChatRecapEntry }>
  terms: string[]
  scope: 'here' | 'all'
  widened: boolean
  partial: boolean
  /** BL-183: what the agent can look through from `cwd` — searchable chats, how many are in this folder, and how many
   *  stay private because memory was off in them (sub-agent transcripts are never counted) */
  counts: {
    searchable: number
    here: number
    private: number
    /** BL-184: of `private`, chats that had memory off */
    memoryOff: number
    /** BL-184: of `private`, chats the user kept out of past chats */
    keptOut: number
  }
  /** BL-184: the chats kept out of past chats, newest first (at most 50) */
  keptOut: Array<{ id: string; title?: string; cwd: string; when: string; keptOutAt: string }>
}

/** GET /api/memory?cwd= — Settings → Memory */
export interface MemoryResponse {
  /** memory.enabled in ~/.ode/settings.json (default true) */
  enabled: boolean
  /** BL-115a: memory.autoLearn (default true): turns suggest memories from what the user says */
  autoLearn: boolean
  /** BL-182: memory.pastChats (default true): the agent may search and read earlier chats (PastChats) */
  pastChats: boolean
  /** every saved memory, newest first */
  memories: MemoryEntry[]
  /** BL-115a: pending suggestions, most confident first */
  candidates: MemoryCandidateEntry[]
  /** ~/.ode/memory.json */
  file: string
  max: { count: number; chars: number }
  /** custom instructions (~/.ode/AGENTS.md) */
  instructions: InstructionsResponse
  sessions?: import('./protocol-memory-sessions').MemorySessionChangeEntry[] // BL-330b: per-chat memory diffs, newest first (cwd-filtered)
}

/** BL-083: one lesson in the experience store (`runs` = distinct successful sessions; `active` = applies in the asked-about folder) */
export interface ExperienceEntry {
  id: string
  kind: 'rule' | 'skill'
  title: string
  text: string
  skillName?: string
  skillFile?: string
  scope: 'user' | 'project'
  project?: string
  status: 'candidate' | 'active' | 'retired'
  runs: number
  ready: boolean
  evidence: Array<{ sessionId: string; at: string; note?: string }>
  uses: { count: number; sessions: string[]; lastAt?: string }
  history: Array<{ at: string; action: string; by: 'agent' | 'user'; sessionId?: string; /** BL-196 retire note */ reason?: string; auto?: { failed: number; ok: number } }>
  /** a user change (or BL-196 automatic retire) that rollback would undo */
  canUndo: boolean
  /** BL-196: chats that used it since it became active — how many ended badly (loop / out of steps) or well; harmful = would be retired */
  outcomes?: { failed: number; ok: number; loop: number; maxSteps: number; harmful: boolean }
  /** BL-196: why it was retired (status retired only); by 'agent' = retired automatically */
  retired?: { at: string; by: 'agent' | 'user'; reason?: string; auto?: { failed: number; ok: number } }
  createdAt: string
  updatedAt: string
  promotedAt?: string
  applies?: boolean
  /** BL-180: brought in from an export; `runs` = successful runs where it came from, `status` = what it was there */
  imported?: { at: string; runs: number; status: 'candidate' | 'active' | 'retired' }
}

/** BL-180: POST /api/experience/import */
export interface ExperienceImportBody {
  /** the file contents (a lesson export, an experience.json or a JSON list of { title, text }) */
  text: string
  /** folder for lessons without one */
  cwd?: string
  /** put every project lesson in this folder */
  into?: string
  dryRun?: boolean
  /** approve the imported lessons that are ready (had enough runs where they came from) */
  approve?: boolean
}

export interface ExperienceImportResponse {
  format: 'ode-agent' | 'store' | 'json-list'
  dryRun: boolean
  found: number
  added: ExperienceEntry[]
  ready: number
  skipped: Array<{ title: string; at: number; code: string; reason: string; id?: string }>
  total: number
  max: number
  /** with approve: ids approved, and the ones that could not be (e.g. a skill name clash) */
  approved?: string[]
  approveFailed?: Array<{ id: string; title: string; reason: string }>
}

/** BL-083: a deleted lesson (its tombstone keeps it from being proposed again) */
export interface ExperienceTombstoneEntry {
  id: string
  kind: 'rule' | 'skill'
  title: string
  scope: 'user' | 'project'
  project?: string
  deletedAt: string
  /** BL-198: why it was deleted (shown to the agent for rules); 'agent' = carried over from an automatic retire */
  reason?: string
  reasonBy?: 'agent' | 'user'
}

/** GET /api/experience?cwd= — Settings → Experience */
export interface ExperienceResponse {
  /** experience.enabled in ~/.ode/settings.json (default true; only works while memory is on) */
  enabled: boolean
  /** BL-196: experience.autoRetire (default true) — retire lessons that keep coinciding with chats that end badly */
  autoRetire: boolean
  /** BL-196: the harm rule: at least `minFails` bad chats and bad ≥ `ratio` × good */
  harm: { minFails: number; ratio: number }
  memoryEnabled: boolean
  /** runs a candidate needs before it can be approved */
  minRuns: number
  /** ready first, then active, candidates, retired; newest first inside each */
  items: ExperienceEntry[]
  tombstones: ExperienceTombstoneEntry[]
  file: string
}

/** POST /api/memory (scope project needs cwd) and PATCH /api/memory/:id */
export interface MemoryBody {
  text?: string
  scope?: 'user' | 'project'
  cwd?: string
  space?: 'assistant' | 'coding' | null
  /** BL-115a (PATCH only) */
  pinned?: boolean
  tags?: string[]
}

/** BL-173: POST /api/memory/tags/rename (`to: ''` = remove everywhere) */
export interface MemoryTagRenameBody {
  from: string
  to: string
}

/** BL-173: answer to a tag rename / merge / remove; `before` goes back to POST /api/memory/tags/restore for Undo */
export interface MemoryTagChangeResponse {
  changed: number
  merged: number
  to: string
  before: Array<{ id: string; tags?: string[]; updatedAt?: string }>
}

/** BL-178: GET /api/memory/undo — the last memory change that can still be taken back (shared with `agent memory undo`) */
export interface MemoryUndoResponse {
  undo: MemoryUndoSummary | null
}
/** BL-178: POST /api/memory/undo — what was taken back */
export interface MemoryUndoDoneResponse {
  undone: MemoryUndoSummary
  restored: number
  duplicates: number
  failed: string[]
}
export type { MemoryUndoSummary }

/** BL-175: POST /api/memory/forget — forget several memories at once */
export interface MemoryForgetBody {
  ids: string[]
}

/** BL-175: the forgotten memories as they were; send them to POST /api/memory/restore { memories } to undo */
export interface MemoryForgetResponse {
  removed: number
  forgotten: MemoryEntry[]
}

/** BL-175: POST /api/memory/restore { memories } */
export interface MemoryRestoreManyResponse {
  restored: number
  duplicates: number
  failed: string[]
}

/** GET/PUT /api/instructions — the custom instructions every session gets */
export interface InstructionsResponse {
  text: string
  path: string
  chars: number
  max: number
}

/** GET / PUT /api/spend-limit (BL-111) */
/** GET/PUT /api/step-limit: the chat step cap and (BL-277a) sub-agents at once, 0 = automatic */
export interface StepLimitView {
  maxSteps: number
  choices: number[]
  subagentParallel: number
  subagentChoices: number[]
}

export interface SpendLimitResponse {
  status: SpendLimitStatus
  /** saved in ~/.ode/settings.json (empty = defaults: ¥0.5, warn only) */
  settings: SpendLimitSettings
  settingsFile: string
  /** usage logs counted */
  ledgers: string[]
}

/** PUT /api/spend-limit: `dailyCny: null` = back to the default; 0 = no limit */
export interface SpendLimitBody {
  dailyCny?: number | null
  hardStop?: boolean | null
  /** INV-6c: per-turn budget (¥); null / 0 = none */
  turnCny?: number | null
}

/** GET / PUT /api/reply-language (BL-112): which language the agent replies in */
export interface ReplyLanguageResponse {
  /** saved in ~/.ode/settings.json: `auto` (default), `match` or a tag like `zh-CN` */
  setting: string
  /** the interface language the app reported (PUT uiLocale), normalized (`zh-CN`, `en`) */
  uiLocale?: string
  /** what new turns use for `cwd` (or the home folder): undefined = no hint, the model mirrors the user */
  effective?: { tag: string; source: 'setting' | 'ui' | 'flag'; name: string }
  /** set when the folder's own .ode/settings(.local).json pins a different value than the user setting */
  project?: string
  settingsFile: string
}

/** PUT /api/reply-language: either or both; `replyLanguage: null` or "auto" = follow the interface language */
export interface ReplyLanguageBody {
  replyLanguage?: string | null
  /** the app's interface language (e.g. navigator.language or the picked UI language); not saved, per server run */
  uiLocale?: string | null
}
