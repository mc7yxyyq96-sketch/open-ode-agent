// part 13: memory, experience and past-chats HTTP methods extracted from AgentClient (no behavior change).
import type {
  MemoryResponse,
  MemoryBody,
  MemoryEntry,
  MemoryProfileResponse,
  MemoryLearnedResponse,
  MemoryReviewResponse,
  ExperienceResponse,
  ExperienceEntry,
  ExperienceTombstoneEntry,
  ExperienceImportBody,
  ExperienceImportResponse,
  PastChatsResponse,
  PastChatsRecentResponse,
  MemoryCandidateEntry,
  MemoryMarkdownExport,
  MemoryForgetResponse,
  MemoryForgetBody,
  MemoryRestoreManyResponse,
  MemoryUndoResponse,
  MemoryUndoDoneResponse,
  MemoryTagChangeResponse,
  MemoryTagRenameBody,
  MemoryImportBody,
  MemoryImportResponse,
} from '@ode/server'

/** Memory / experience / past-chats methods; AgentClient implements `protected req()`. */
export abstract class MemoryClientMethods {
  protected abstract req<T>(method: string, p: string, body?: unknown, signal?: AbortSignal): Promise<T>

  /** saved memories (`active` = reaches sessions in `cwd`), the memory switch and custom instructions */
  memory(cwd?: string) {
    return this.req<MemoryResponse>('GET', `/api/memory${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** save a memory by hand (scope project needs cwd); duplicates come back with duplicate: true */
  addMemory(b: MemoryBody & { text: string }) {
    return this.req<{ memory: MemoryEntry; duplicate: boolean }>('POST', '/api/memory', b)
  }
  updateMemory(id: string, b: MemoryBody) {
    return this.req<{ memory: MemoryEntry }>('PATCH', `/api/memory/${encodeURIComponent(id)}`, b)
  }
  /** the user's profile document (one editable text about the user) */
  memoryProfile() {
    return this.req<MemoryProfileResponse>('GET', '/api/memory/profile')
  }
  saveMemoryProfile(text: string) {
    return this.req<MemoryProfileResponse>('PUT', '/api/memory/profile', { text })
  }
  /** facts chats and bots saved on their own, for review (bot = one bot's id; pending = only not reviewed) */
  learnedMemories(o: { bot?: string; pending?: boolean } = {}) {
    const q = new URLSearchParams()
    if (o.bot) q.set('bot', o.bot)
    if (o.pending) q.set('pending', '1')
    return this.req<MemoryLearnedResponse>('GET', `/api/memory/learned${q.size ? `?${q}` : ''}`)
  }
  /** keep a learned fact as it is, or move it into the profile document */
  reviewMemory(id: string, action: 'keep' | 'profile') {
    return this.req<MemoryReviewResponse>('POST', `/api/memory/learned/${encodeURIComponent(id)}/review`, { action })
  }
  deleteMemory(id: string) {
    return this.req<{ ok: true }>('DELETE', `/api/memory/${encodeURIComponent(id)}`)
  }
  /** forget every memory (or one scope / one project's) */
  clearMemories(o: { scope?: 'user' | 'project'; cwd?: string } = {}) {
    const q = new URLSearchParams()
    if (o.scope) q.set('scope', o.scope)
    if (o.cwd) q.set('cwd', o.cwd)
    const qs = q.toString()
    return this.req<{ removed: number }>('DELETE', `/api/memory${qs ? `?${qs}` : ''}`)
  }
  /** the experience store (lessons from successful runs; `applies` = reaches sessions in `cwd`) */
  experience(cwd?: string) {
    return this.req<ExperienceResponse>('GET', `/api/experience${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** approve a ready candidate (force = before it has enough runs) or bring back a retired one */
  promoteExperience(id: string, o: { force?: boolean } = {}) {
    return this.req<{ item: ExperienceEntry }>('POST', `/api/experience/${encodeURIComponent(id)}/promote`, o)
  }
  /** `reason` (optional, ≤ 200 chars) is kept and shown to the agent so it doesn't bring the lesson back */
  retireExperience(id: string, reason?: string) {
    return this.req<{ item: ExperienceEntry; skillKept?: boolean }>('POST', `/api/experience/${encodeURIComponent(id)}/retire`, reason ? { reason } : {})
  }
  /** undo the last user change (approve / edit / retire) */
  rollbackExperience(id: string) {
    return this.req<{ item: ExperienceEntry; undid: string }>('POST', `/api/experience/${encodeURIComponent(id)}/rollback`, {})
  }
  editExperience(id: string, b: { title?: string; text?: string }) {
    return this.req<{ item: ExperienceEntry }>('PATCH', `/api/experience/${encodeURIComponent(id)}`, b)
  }
  /** delete (leaves a tombstone so it isn't proposed again); `reason` is kept and shown to the agent */
  deleteExperience(id: string, reason?: string) {
    return this.req<{ ok: true; skillKept: boolean; tombstone?: ExperienceTombstoneEntry }>('DELETE', `/api/experience/${encodeURIComponent(id)}`, reason ? { reason } : undefined)
  }
  /** add / change (or with null clear) why a deleted lesson was deleted */
  setExperienceTombstoneReason(id: string, reason: string | null) {
    return this.req<{ tombstone: ExperienceTombstoneEntry }>('PATCH', `/api/experience/tombstones/${encodeURIComponent(id)}`, { reason })
  }
  restoreExperience(id: string) {
    return this.req<{ item: ExperienceEntry }>('POST', `/api/experience/tombstones/${encodeURIComponent(id)}/restore`, {})
  }
  forgetExperienceTombstone(id: string) {
    return this.req<{ ok: true }>('DELETE', `/api/experience/tombstones/${encodeURIComponent(id)}`)
  }
  setExperienceEnabled(enabled: boolean) {
    return this.req<{ enabled: boolean; autoRetire: boolean }>('PUT', '/api/experience/settings', { enabled })
  }
  /** retire lessons that keep coinciding with chats that end badly (experience.autoRetire) */
  setExperienceAutoRetire(autoRetire: boolean) {
    return this.req<{ enabled: boolean; autoRetire: boolean }>('PUT', '/api/experience/settings', { autoRetire })
  }
  /** lessons as an export file (default active ones everywhere; `cwd` = only those that apply there) */
  exportExperience(o: { cwd?: string; statuses?: Array<'active' | 'candidate' | 'retired'> } = {}) {
    const q = new URLSearchParams()
    if (o.cwd) q.set('cwd', o.cwd)
    if (o.statuses?.length) q.set('statuses', o.statuses.join(','))
    const qs = q.toString()
    return this.req<{ format: 'ode-agent-experience'; version: 1; exportedAt: string; lessons: Array<Record<string, unknown>> }>('GET', `/api/experience/export${qs ? `?${qs}` : ''}`)
  }
  /** bring lessons in from an export (they arrive as candidates; `approve` approves the ready ones) */
  importExperience(b: ExperienceImportBody) {
    return this.req<ExperienceImportResponse>('POST', '/api/experience/import', b)
  }
  /** memory on/off for new sessions (memory.enabled in ~/.ode/settings.json) */
  setMemoryEnabled(enabled: boolean) {
    return this.req<{ enabled: boolean }>('PUT', '/api/memory/settings', { enabled })
  }
  /** memory.autoLearn: suggest memories from what the user says */
  setMemoryAutoLearn(autoLearn: boolean) {
    return this.req<{ enabled: boolean; autoLearn: boolean }>('PUT', '/api/memory/settings', { autoLearn })
  }
  /** memory.pastChats: the agent may search and read earlier chats (PastChats) */
  setMemoryPastChats(pastChats: boolean) {
    return this.req<{ enabled: boolean; autoLearn: boolean; pastChats: boolean }>('PUT', '/api/memory/settings', { pastChats })
  }
  /** what PastChats would find for `q` from `cwd` */
  pastChats(q: string, o: { cwd?: string; scope?: 'here' | 'all'; limit?: number; /** leave this chat out of the hits and counts */ exclude?: string } = {}) {
    const p = new URLSearchParams({ q, ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.scope ? { scope: o.scope } : {}), ...(o.limit ? { limit: String(o.limit) } : {}), ...(o.exclude ? { exclude: o.exclude } : {}) })
    return this.req<PastChatsResponse>('GET', `/api/memory/past-chats?${p}`)
  }
  /** the latest earlier chats with recaps (or, with `file`, the ones whose edits changed it) */
  recentPastChats(o: { cwd?: string; scope?: 'here' | 'all'; limit?: number; file?: string; /** leave this chat out */ exclude?: string } = {}) {
    const p = new URLSearchParams({ ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.scope ? { scope: o.scope } : {}), ...(o.limit ? { limit: String(o.limit) } : {}), ...(o.file !== undefined ? { file: o.file } : {}), ...(o.exclude ? { exclude: o.exclude } : {}) })
    return this.req<PastChatsRecentResponse>('GET', `/api/memory/past-chats/recent?${p}`)
  }
  /** pin / unpin (pinned memories are always in the prompt) */
  pinMemory(id: string, pinned: boolean) {
    return this.updateMemory(id, { pinned })
  }
  /** accept a suggested memory (optionally edited, or with another scope) */
  acceptMemoryCandidate(id: string, b: MemoryBody = {}) {
    return this.req<{ memory: MemoryEntry; duplicate: boolean }>('POST', `/api/memory/candidates/${encodeURIComponent(id)}/accept`, b)
  }
  /** reject a suggestion; the same idea isn't suggested again */
  rejectMemoryCandidate(id: string) {
    return this.req<{ ok: true }>('POST', `/api/memory/candidates/${encodeURIComponent(id)}/reject`)
  }
  clearMemoryCandidates() {
    return this.req<{ removed: number }>('DELETE', '/api/memory/candidates')
  }
  /** every memory and suggestion as JSON */
  exportMemories() {
    return this.req<{ exportedAt: string; memories: MemoryEntry[]; candidates: MemoryCandidateEntry[]; profile?: string }>('GET', '/api/memory/export')
  }
  /** every memory as readable Markdown notes (re-importable; suggestions left out) */
  exportMemoriesMarkdown() {
    return this.req<MemoryMarkdownExport>('GET', '/api/memory/export?format=md')
  }
  /** Undo for Forget: put a forgotten memory back as it was */
  restoreMemory(memory: MemoryEntry) {
    const { active: _a, ...m } = memory
    return this.req<{ memory: MemoryEntry; duplicate: boolean }>('POST', '/api/memory/restore', { memory: m })
  }
  /** forget several memories at once; keep `forgotten` for restoreMemories (Undo) */
  forgetMemories(ids: string[]) {
    return this.req<MemoryForgetResponse>('POST', '/api/memory/forget', { ids } satisfies MemoryForgetBody)
  }
  /** Undo for forgetMemories / clearMemories: put them all back as they were */
  restoreMemories(memories: MemoryEntry[]) {
    return this.req<MemoryRestoreManyResponse>('POST', '/api/memory/restore', { memories: memories.map(({ active: _a, ...m }) => m) })
  }
  /** the last memory change that can still be taken back (app or terminal; null = none) */
  memoryUndo() {
    return this.req<MemoryUndoResponse>('GET', '/api/memory/undo')
  }
  /** take back the last memory change (the same as `agent memory undo`) */
  undoMemory() {
    return this.req<MemoryUndoDoneResponse>('POST', '/api/memory/undo')
  }
  /** rename a tag on every memory (into an existing tag = merge) */
  renameMemoryTag(from: string, to: string) {
    return this.req<MemoryTagChangeResponse>('POST', '/api/memory/tags/rename', { from, to } satisfies MemoryTagRenameBody)
  }
  /** remove a tag from every memory (the memories stay) */
  removeMemoryTag(tag: string) {
    return this.req<MemoryTagChangeResponse>('POST', '/api/memory/tags/remove', { tag })
  }
  /** Undo for renameMemoryTag/removeMemoryTag: pass the `before` it returned */
  restoreMemoryTags(before: MemoryTagChangeResponse['before']) {
    return this.req<{ restored: number }>('POST', '/api/memory/tags/restore', { before })
  }
  /** import memories from a file's text (Open Ode Agent export, JSON list, Markdown notes); dryRun = preview only */
  importMemories(b: MemoryImportBody) {
    return this.req<MemoryImportResponse>('POST', '/api/memory/import', b)
  }
  /** search memories the way the Recall tool does */
  recallMemories(q: string, o: { cwd?: string; tag?: string; limit?: number } = {}) {
    const p = new URLSearchParams({ q })
    if (o.cwd) p.set('cwd', o.cwd)
    if (o.tag) p.set('tag', o.tag)
    if (o.limit) p.set('limit', String(o.limit))
    return this.req<{ hits: Array<{ memory: MemoryEntry; score: number }> }>('GET', `/api/memory/recall?${p}`)
  }
}
