import { editFileWithPoint, EDIT_LIMITS, loadSettings, openForEdit, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { FileEditResponse, FileSaveBody, FileSaveResponse } from './protocol'

/** the only fields a save may carry (anything else is a 400, not ignored) */
const SAVE_FIELDS = new Set(['path', 'text', 'baseHash', 'overwrite'])
const HASH_RE = /^[0-9a-f]{64}$/

/** FE-a: is this a well-formed save body? (whitelist; `text` ≤ 4 × the byte limit in UTF-16 units; hashes are sha256 hex) */
export function saveBodyError(b: unknown): string | undefined {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'body must be an object'
  const o = b as Record<string, unknown>
  const extra = Object.keys(o).filter((k) => !SAVE_FIELDS.has(k))
  if (extra.length) return `unexpected field: ${extra[0]}`
  if (typeof o.path !== 'string' || !o.path || o.path.length > 4096 || o.path.includes('\0')) return 'path must be a file path'
  if (typeof o.text !== 'string') return 'text must be a string'
  if (o.text.length > EDIT_LIMITS.maxBytes * 4) return 'text is too large'
  if (typeof o.baseHash !== 'string' || !HASH_RE.test(o.baseHash)) return 'baseHash must be the sha256 of the version you opened'
  if (o.overwrite !== undefined && (typeof o.overwrite !== 'string' || !HASH_RE.test(o.overwrite))) return 'overwrite must be the sha256 of the version on disk'
  return undefined
}

/**
 * FE-a: the editable file panel. Both routes work only in the chat's own folder and run every check on this side
 * (core `openForEdit` / `editFileWithPoint`: folder, symlinks, secrets, deny rules, .git, binary, size); the renderer's
 * checks are only there to explain. Not on the phone allow-list (remote.ts), so a paired phone gets 403.
 */
export function fileEditRoutes(app: Hono, d: { store: SessionStore; getLive: (id: string) => LiveSession | undefined; home?: string }): void {
  const rules = (cwd: string) => {
    try {
      return loadSettings(cwd, d.home).permissions
    } catch {
      return undefined
    }
  }
  /** GET /api/sessions/:id/file/edit?path= — the file as the editor gets it (text, version hash, line endings) or why not */
  app.get('/api/sessions/:id/file/edit', (c) => {
    const l = d.getLive(c.req.param('id'))
    const s = l && d.store.get(l.id)
    if (!l || !s) return c.json({ error: 'not found' }, 404)
    const file = c.req.query('path')
    if (!file) return c.json({ error: 'path is required' }, 400)
    const cwd = s.meta.cwd
    return c.json(openForEdit(cwd, file, { rules: rules(cwd) }) satisfies FileEditResponse)
  })
  /** POST /api/sessions/:id/file/save — write it only if it is still the version you opened (else 'conflict' with the one on disk); leaves a restore point */
  app.post('/api/sessions/:id/file/save', async (c) => {
    const l = d.getLive(c.req.param('id'))
    const s = l && d.store.get(l.id)
    if (!l || !s) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => undefined)) as FileSaveBody | undefined
    const bad = saveBodyError(b)
    if (bad || !b) return c.json({ error: bad ?? 'bad body' }, 400)
    const cwd = s.meta.cwd
    try {
      const r = editFileWithPoint({ store: d.store, sessionId: l.id, cwd, file: b.path, text: b.text, baseHash: b.baseHash, ...(b.overwrite ? { overwrite: b.overwrite } : {}), rules: rules(cwd) })
      return c.json(r satisfies FileSaveResponse)
    } catch (e: any) {
      return c.json({ error: `could not save: ${e?.code ?? e?.message ?? e}` }, 500)
    }
  })
}
