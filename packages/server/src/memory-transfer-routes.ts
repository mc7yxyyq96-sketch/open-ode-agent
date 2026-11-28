/**
 * Memory export / import routes (BL-115a / BL-166 / BL-167), split out of memory-routes.ts (size cap) for BL-352e:
 *   GET  /api/memory/export            — memories + suggestions as JSON, plus `profile` (your profile document) when set
 *   GET  /api/memory/export?format=md  — readable Markdown notes; your profile first in its own block
 *   POST /api/memory/import            — { text, scope?, cwd?, dryRun?, profile?: merge|replace|skip }
 */
import { exportMemories, importMemories, loadMemories, memoriesMarkdown, MemoryImportError, PROFILE_IMPORT_MODES, profileImportChanges, readProfile } from '@ode/core'
import type { Hono } from 'hono'
import type { MemoryImportBody, MemoryImportResponse, MemoryMarkdownExport } from './protocol'

type Fail = (c: { json: (b: unknown, s: 400 | 404) => Response }, e: unknown) => Response
export function memoryTransferRoutes(app: Hono, d: { home: string; memoryChanged: () => void; memoryFail: Fail; absCwd: (v: unknown) => string | undefined | false }) {
  const { home, memoryChanged, memoryFail, absCwd } = d
  /** BL-115a: memories (and pending suggestions) as JSON, for a download */
  app.get('/api/memory/export', (c) => {
    // BL-167: ?format=md = the memories as readable Markdown notes (re-importable; suggestions left out)
    if (c.req.query('format') === 'md') {
      const memories = loadMemories(home)
      const profile = readProfile(home).text.trim()
      const res: MemoryMarkdownExport = { markdown: memoriesMarkdown(memories, { profile }), count: memories.length, ...(profile ? { profile: true } : {}) }
      return c.json(res)
    }
    return c.json(exportMemories(home))
  })
  /** BL-166: import memories from a file's text (our export, a JSON list, or Markdown notes); dryRun only previews */
  app.post('/api/memory/import', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<MemoryImportBody>
    if (typeof b.text !== 'string') return c.json({ error: 'text must be the file contents' }, 400)
    const cwd = absCwd(b.cwd)
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (b.scope !== undefined && b.scope !== 'user' && b.scope !== 'project') return c.json({ error: 'scope must be user or project', code: 'bad-scope' }, 400)
    if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') return c.json({ error: 'dryRun must be true or false' }, 400)
    if (b.profile !== undefined && !PROFILE_IMPORT_MODES.includes(b.profile)) return c.json({ error: 'profile must be merge, replace or skip', code: 'bad-scope' }, 400)
    try {
      const r = importMemories(home, b.text, { ...(b.scope ? { scope: b.scope } : {}), ...(cwd ? { cwd } : {}), dryRun: b.dryRun === true, ...(b.profile ? { profile: b.profile } : {}) })
      // BL-352e: a changed profile reaches running chats the same way (promptStale watches it)
      const changed = r.added.length > 0 || profileImportChanges(r.profile)
      if (!r.dryRun && changed) memoryChanged()
      const res: MemoryImportResponse = r
      return c.json(res, r.dryRun || !changed ? 200 : 201)
    } catch (e) {
      if (e instanceof MemoryImportError) return c.json({ error: e.message, code: e.code }, e.code === 'too-big' ? 413 : 400)
      return memoryFail(c, e)
    }
  })
}
