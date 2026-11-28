import path from 'node:path'
import {
  type SessionStore,
  loadSettings,
  addMemory,
  clearMemories,
  saveMemoryUndo,
  settleMemoryUndo,
  readMemoryUndo,
  undoMemoryChange,
  memoryUndoSummary,
  forgetMemories,
  restoreMemories,
  CUSTOM_INSTRUCTIONS_MAX,
  customInstructionsFile,
  deleteMemory,
  restoreMemory,
  renameMemoryTag,
  removeMemoryTag,
  restoreMemoryTags,
  type MemoryTagsSnapshot,
  loadMemories,
  MemoryError,
  memoryFile,
  MEMORY_MAX_CHARS,
  MEMORY_MAX_COUNT,
  readCustomInstructions,
  saveCustomInstructions,
  saveMemorySetting,
  searchPastChats,
  recentPastChats,
  pastChatsTouching,
  pastChatCounts,
  keptOutPastChats,
  saveHelperSettings,
  listMemoryCandidates,
  acceptMemoryCandidate,
  rejectMemoryCandidate,
  clearMemoryCandidates,
  MemoryCandidateError,
  recallMemories,
  memoriesFor,
  updateMemory,
  isMemorySpace,
} from '@ode/core'
import type { Hono } from 'hono'
import { memorySessionsView } from './memory-sessions'
import { memoryProfileRoutes } from './memory-profile'
import { memoryTransferRoutes } from './memory-transfer-routes'
import { memoryExperienceRoutes } from './memory-experience'
import type {
  MemoryResponse,
  PastChatsResponse,
  PastChatsRecentResponse,
  MemoryEntry,
  MemoryCandidateEntry,
  MemoryBody,
  MemoryTagRenameBody,
  MemoryTagChangeResponse,
  MemoryUndoResponse,
  MemoryUndoDoneResponse,
  MemoryForgetBody,
  MemoryForgetResponse,
  MemoryRestoreManyResponse,
  InstructionsResponse,
} from './protocol'
import type { LiveSession } from './live-session'

/** Settings → Memory / Experience / custom instructions routes (BL-082, BL-083; BL-342: split out of app.ts, routes unchanged). Returns the helpers app.ts shares. */
export function memoryRoutes(app: Hono, d: { home: string; live: Map<string, LiveSession>; store: SessionStore; memoryEnabled: () => boolean; helpersAutoContinue: () => boolean }) {
  const { home, live, store, memoryEnabled, helpersAutoContinue } = d
  /** BL-082: Settings → Memory — saved memories, the memory switch and custom instructions (~/.ode/AGENTS.md) */
  const instructionsInfo = (): InstructionsResponse => {
    const text = readCustomInstructions(home)
    return { text, path: customInstructionsFile(home), chars: text.trim().length, max: CUSTOM_INSTRUCTIONS_MAX }
  }
  const memoryPastChats = () => {
    try {
      return loadSettings(home, home).memory?.pastChats ?? true
    } catch {
      return true
    }
  }
  const memoryAutoLearn = () => {
    try {
      return loadSettings(home, home).memory?.autoLearn ?? true
    } catch {
      return true
    }
  }
  /** memories / instructions changed: idle sessions rebuild their prompt on the next turn */
  const memoryChanged = () => {
    for (const l of live.values()) if (!l.busy) l.session = undefined
  }
  const memoryFail = (c: { json: (b: unknown, s: 400 | 404) => Response }, e: unknown) =>
    e instanceof MemoryError ? c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : 400) : c.json({ error: (e as Error).message }, 400)
  /** BL-178: where a memory change came from, for the shared undo journal (always the app here) */
  const memVia = (): 'app' => 'app'
  const absCwd = (v: unknown): string | undefined | false => (v === undefined || v === '' ? undefined : typeof v === 'string' && path.isAbsolute(v) ? path.resolve(v) : false)
  memoryProfileRoutes(app, { home, store, memoryChanged, via: memVia }) // BL-352b
  memoryTransferRoutes(app, { home, memoryChanged, memoryFail, absCwd }) // BL-166 / BL-167 / BL-352e: export + import
  app.get('/api/memory', (c) => {
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const inside = (p: string | undefined) => !!cwd && !!p && (cwd === p || cwd.startsWith(p.endsWith(path.sep) ? p : p + path.sep))
    const memories: MemoryEntry[] = loadMemories(home)
      .map((m) => ({ ...m, ...(cwd ? { active: m.scope === 'user' || inside(m.project) } : {}) }))
      .sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))
    const candidates: MemoryCandidateEntry[] = listMemoryCandidates(home).map((m) => ({ ...m, ...(cwd ? { active: m.scope === 'user' || inside(m.project) } : {}) }))
    const res: MemoryResponse = { enabled: memoryEnabled(), autoLearn: memoryAutoLearn(), pastChats: memoryPastChats(), memories, candidates, file: memoryFile(home), max: { count: MEMORY_MAX_COUNT, chars: MEMORY_MAX_CHARS }, instructions: instructionsInfo(), sessions: memorySessionsView(home, store, cwd) }
    return c.json(res)
  })
  /** BL-167: Undo for Forget: put the memory back as it was (same id, tags, pin) */
  app.post('/api/memory/restore', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { memory?: unknown; memories?: unknown }
    // BL-175: several at once (Undo for "Clear…"): { memories: [...] } → { restored, duplicates, failed }
    if (b.memories !== undefined) {
      if (!Array.isArray(b.memories) || b.memories.length > 1000 || b.memories.some((m) => !m || typeof m !== 'object' || Array.isArray(m))) return c.json({ error: 'memories must be a list of forgotten memories' }, 400)
      const r = restoreMemories(home, b.memories as MemoryEntry[])
      settleMemoryUndo(home, loadMemories(home))
      if (r.restored) memoryChanged()
      const res: MemoryRestoreManyResponse = r
      return c.json(res)
    }
    if (!b.memory || typeof b.memory !== 'object' || Array.isArray(b.memory)) return c.json({ error: 'memory must be the forgotten memory' }, 400)
    try {
      const r = restoreMemory(home, b.memory as MemoryEntry)
      settleMemoryUndo(home, loadMemories(home))
      if (!r.duplicate) memoryChanged()
      return c.json(r, r.duplicate ? 200 : 201)
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  /** BL-173: rename a tag on every memory (merges into an existing tag; `to: ''` removes it everywhere) */
  app.post('/api/memory/tags/rename', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<MemoryTagRenameBody>
    if (typeof b.from !== 'string' || typeof b.to !== 'string') return c.json({ error: 'from and to must be tag names' }, 400)
    try {
      const all = loadMemories(home)
      const r: MemoryTagChangeResponse = renameMemoryTag(home, b.from, b.to)
      if (r.changed) {
        // BL-178: `agent memory undo` (and POST /api/memory/undo) can take it back too
        const from = b.from.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-')
        const action = !r.to ? 'remove' : r.merged || all.some((m) => m.tags?.includes(r.to)) ? 'merge' : 'rename'
        saveMemoryUndo(home, { kind: 'tags', at: new Date().toISOString(), action, from, to: r.to, before: r.before, via: memVia() })
        memoryChanged()
      }
      return c.json(r)
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  /** BL-173: remove a tag from every memory */
  app.post('/api/memory/tags/remove', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { tag?: unknown }
    if (typeof b.tag !== 'string') return c.json({ error: 'tag must be a tag name' }, 400)
    try {
      const r: MemoryTagChangeResponse = removeMemoryTag(home, b.tag)
      if (r.changed) {
        saveMemoryUndo(home, { kind: 'tags', at: new Date().toISOString(), action: 'remove', from: b.tag.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-'), to: '', before: r.before, via: memVia() })
        memoryChanged()
      }
      return c.json(r)
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  /** BL-173: Undo for a tag rename/merge/remove */
  app.post('/api/memory/tags/restore', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { before?: unknown }
    if (!Array.isArray(b.before) || b.before.some((x) => !x || typeof x !== 'object' || typeof (x as { id?: unknown }).id !== 'string')) return c.json({ error: 'before must be the list from the tag change' }, 400)
    try {
      const r = restoreMemoryTags(home, b.before as MemoryTagsSnapshot[])
      settleMemoryUndo(home, loadMemories(home))
      if (r.restored) memoryChanged()
      return c.json(r)
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  /** BL-115a: search like the Recall tool does (`cwd`: only memories that apply there) */
  app.get('/api/memory/recall', (c) => {
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const items = cwd ? memoriesFor(home, cwd) : loadMemories(home)
    const limit = Number(c.req.query('limit') ?? 8)
    const tag = c.req.query('tag')
    const hits = recallMemories(items, c.req.query('q') ?? '', { ...(tag ? { tag } : {}), ...(Number.isFinite(limit) ? { limit } : {}) })
    return c.json({ hits: hits.map((h) => ({ memory: h.memory as MemoryEntry, score: h.score })) })
  })
  /** BL-115a: accept a suggestion (optionally edited / with another scope); it becomes a memory */
  app.post('/api/memory/candidates/:id/accept', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MemoryBody
    const cwd = absCwd(b.cwd)
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (b.scope !== undefined && b.scope !== 'user' && b.scope !== 'project') return c.json({ error: 'scope must be user or project', code: 'bad-scope' }, 400)
    try {
      const r = acceptMemoryCandidate(home, c.req.param('id'), { ...(b.text !== undefined ? { text: b.text } : {}), ...(b.scope ? { scope: b.scope } : {}), ...(cwd ? { cwd } : {}) })
      memoryChanged()
      return c.json(r, 201)
    } catch (e) {
      if (e instanceof MemoryCandidateError) return c.json({ error: e.message, code: 'not-found' }, 404)
      return memoryFail(c, e)
    }
  })
  /** BL-115a: reject a suggestion (the same idea is not suggested again) */
  app.post('/api/memory/candidates/:id/reject', (c) => {
    if (!rejectMemoryCandidate(home, c.req.param('id'))) return c.json({ error: 'No such suggestion', code: 'not-found' }, 404)
    return c.json({ ok: true })
  })
  app.delete('/api/memory/candidates', (c) => c.json({ removed: clearMemoryCandidates(home) }))
  app.post('/api/memory', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MemoryBody
    const cwd = absCwd(b.cwd)
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (b.scope !== undefined && b.scope !== 'user' && b.scope !== 'project') return c.json({ error: 'scope must be user or project', code: 'bad-scope' }, 400)
    if (b.space != null && !isMemorySpace(b.space)) return c.json({ error: 'space must be assistant, coding or null', code: 'bad-scope' }, 400)
    try {
      const r = addMemory(home, { text: b.text as string, scope: b.scope ?? 'user', ...(cwd ? { cwd } : {}), ...(b.space ? { space: b.space } : {}), source: 'user' })
      if (!r.duplicate) memoryChanged()
      return c.json(r, r.duplicate ? 200 : 201)
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  /** BL-115c: background-helper settings (auto-continue) */
  app.get('/api/helpers/settings', (c) => c.json({ autoContinue: helpersAutoContinue() }))
  app.put('/api/helpers/settings', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { autoContinue?: unknown }
    if (typeof b.autoContinue !== 'boolean') return c.json({ error: 'autoContinue must be true or false' }, 400)
    try {
      saveHelperSettings(home, { autoContinue: b.autoContinue })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
    // idle chats whose helpers already finished continue now
    if (b.autoContinue) for (const l of live.values()) l.autoContinue?.poke()
    return c.json({ autoContinue: helpersAutoContinue() })
  })
  /** turn memory on/off for new sessions (and idle ones without their own switch) */
  app.put('/api/memory/settings', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; autoLearn?: unknown; pastChats?: unknown }
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
    if (b.autoLearn !== undefined && typeof b.autoLearn !== 'boolean') return c.json({ error: 'autoLearn must be true or false' }, 400)
    if (b.pastChats !== undefined && typeof b.pastChats !== 'boolean') return c.json({ error: 'pastChats must be true or false' }, 400)
    if (b.enabled === undefined && b.autoLearn === undefined && b.pastChats === undefined) return c.json({ error: 'enabled must be true or false' }, 400)
    try {
      saveMemorySetting(home, {
        ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
        ...(typeof b.autoLearn === 'boolean' ? { autoLearn: b.autoLearn } : {}),
        ...(typeof b.pastChats === 'boolean' ? { pastChats: b.pastChats } : {}),
      })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
    memoryChanged()
    return c.json({ enabled: memoryEnabled(), autoLearn: memoryAutoLearn(), pastChats: memoryPastChats() })
  })
  app.patch('/api/memory/:id', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as MemoryBody
    const cwd = absCwd(b.cwd)
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (b.scope !== undefined && b.scope !== 'user' && b.scope !== 'project') return c.json({ error: 'scope must be user or project', code: 'bad-scope' }, 400)
    try {
      if (b.pinned !== undefined && typeof b.pinned !== 'boolean') return c.json({ error: 'pinned must be true or false' }, 400)
      if (b.tags !== undefined && (!Array.isArray(b.tags) || b.tags.some((x) => typeof x !== 'string'))) return c.json({ error: 'tags must be a list of strings' }, 400)
      if (b.space !== undefined && b.space !== null && !isMemorySpace(b.space)) return c.json({ error: 'space must be assistant, coding or null', code: 'bad-scope' }, 400)
      const was = loadMemories(home).find((m) => m.id === c.req.param('id'))
      const memory = updateMemory(home, c.req.param('id'), {
        ...(b.text !== undefined ? { text: b.text } : {}),
        ...(b.scope ? { scope: b.scope } : {}),
        ...(cwd ? { cwd } : {}),
        ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
        ...(b.tags !== undefined ? { tags: b.tags } : {}),
        ...(b.space !== undefined ? { space: b.space } : {}),
      })
      // BL-178: a change of words, place or tags can be taken back with `agent memory undo` too (pin on/off is one tap back)
      const sameTags = JSON.stringify(was?.tags ?? []) === JSON.stringify(memory.tags ?? [])
      if (was && (was.text !== memory.text || was.scope !== memory.scope || (was.project ?? '') !== (memory.project ?? '') || !sameTags || was.space !== memory.space))
        saveMemoryUndo(home, { kind: 'edit', at: new Date().toISOString(), before: was, via: memVia() })
      memoryChanged()
      return c.json({ memory })
    } catch (e) {
      return memoryFail(c, e)
    }
  })
  app.delete('/api/memory/:id', (c) => {
    const was = loadMemories(home).find((m) => m.id === c.req.param('id'))
    if (!was || !deleteMemory(home, was.id)) return c.json({ error: 'No such memory', code: 'not-found' }, 404)
    // BL-176: `agent memory undo` in a terminal can bring it back too
    saveMemoryUndo(home, { kind: 'forget', at: new Date().toISOString(), items: [was], via: memVia() })
    memoryChanged()
    return c.json({ ok: true })
  })
  /** BL-175: forget the memories with these ids in one go; answers with them as they were, for Undo */
  app.post('/api/memory/forget', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<MemoryForgetBody>
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 1000 || b.ids.some((x) => typeof x !== 'string')) return c.json({ error: 'ids must be a list of memory ids' }, 400)
    const forgotten = forgetMemories(home, b.ids)
    if (forgotten.length) {
      saveMemoryUndo(home, { kind: 'forget', at: new Date().toISOString(), items: forgotten, via: memVia() })
      memoryChanged()
    }
    const res: MemoryForgetResponse = { removed: forgotten.length, forgotten }
    return c.json(res)
  })
  /** BL-178: the last memory change that can still be taken back (one shared journal: app, phone and `agent memory undo`) */
  /** BL-182: what PastChats finds for `q` from folder `cwd` (the same search the agent runs; ?scope=all for every folder) */
  /** BL-186: the latest earlier chats with a recap each, or (?file=) the chats whose edits changed that file */
  app.get('/api/memory/past-chats/recent', (c) => {
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const scope = c.req.query('scope')
    if (scope !== undefined && scope !== 'here' && scope !== 'all') return c.json({ error: 'scope must be here or all' }, 400)
    const limit = Number(c.req.query('limit') ?? 5)
    const file = c.req.query('file')
    if (file !== undefined && (!file.trim() || file.length > 1000)) return c.json({ error: 'file must be a path' }, 400)
    // BL-187: ?exclude= leaves out the chat the preview is shown from (the agent never looks back at its own chat)
    const exclude = c.req.query('exclude')
    const o = { cwd: cwd ?? home, ...(scope ? { scope: scope as 'here' | 'all' } : {}), ...(Number.isFinite(limit) ? { limit } : {}), ...(exclude ? { excludeId: exclude } : {}) }
    const r = file !== undefined ? pastChatsTouching(store, file, o) : recentPastChats(store, o)
    return c.json({ enabled: memoryEnabled() && memoryPastChats(), ...r } satisfies PastChatsRecentResponse)
  })
  app.get('/api/memory/past-chats', (c) => {
    const q = c.req.query('q') ?? ''
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const scope = c.req.query('scope')
    if (scope !== undefined && scope !== 'here' && scope !== 'all') return c.json({ error: 'scope must be here or all' }, 400)
    const limit = Number(c.req.query('limit') ?? 5)
    // BL-188: ?exclude= leaves the chat the preview is shown from out of the search and the counts (as the agent does)
    const exclude = c.req.query('exclude') || undefined
    const r = searchPastChats(store, q, { cwd: cwd ?? home, ...(scope ? { scope } : {}), ...(Number.isFinite(limit) ? { limit } : {}), ...(exclude ? { excludeId: exclude } : {}) })
    // BL-183: the same counts `agent memory chats` prints, so Settings → Memory can say what the agent can see
    // BL-184: memory-off and kept-out chats counted apart, plus the kept-out list (so they can be let back in)
    const counts = pastChatCounts(store, cwd ?? home, exclude)
    return c.json({ enabled: memoryEnabled() && memoryPastChats(), ...r, counts, keptOut: keptOutPastChats(store) } satisfies PastChatsResponse)
  })
  app.get('/api/memory/undo', (c) => {
    const e = readMemoryUndo(home)
    const res: MemoryUndoResponse = { undo: e ? memoryUndoSummary(e, new Map(loadMemories(home).map((m) => [m.id, m.text]))) : null }
    return c.json(res)
  })
  /** BL-178: take it back (the same as `agent memory undo`); 404 nothing-to-undo when there is none */
  app.post('/api/memory/undo', (c) => {
    const r = undoMemoryChange(home)
    if (!r) return c.json({ error: 'Nothing to undo.', code: 'nothing-to-undo' }, 404)
    if (r.restored) memoryChanged()
    const res: MemoryUndoDoneResponse = { undone: memoryUndoSummary(r.entry), restored: r.restored, duplicates: r.duplicates, failed: r.failed }
    return c.json(res)
  })
  /** forget every memory (?scope=user|project, ?cwd= = only that project's) */
  app.delete('/api/memory', (c) => {
    const scope = c.req.query('scope')
    if (scope !== undefined && scope !== 'user' && scope !== 'project') return c.json({ error: 'scope must be user or project' }, 400)
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const removed = clearMemories(home, { ...(scope ? { scope } : {}), ...(cwd ? { project: cwd } : {}) })
    if (removed) memoryChanged()
    return c.json({ removed })
  })
  memoryExperienceRoutes(app, { home, memoryChanged, absCwd }) // BL-342-p11: Settings → Experience routes
  app.get('/api/instructions', (c) => c.json(instructionsInfo()))
  app.put('/api/instructions', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { text?: unknown }
    if (typeof b.text !== 'string') return c.json({ error: 'text must be a string' }, 400)
    try {
      saveCustomInstructions(home, b.text)
    } catch (e) {
      return memoryFail(c, e)
    }
    memoryChanged()
    return c.json(instructionsInfo())
  })
}
