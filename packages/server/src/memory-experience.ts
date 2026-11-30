/**
 * Settings → Experience routes (lessons from successful runs; only the user approves, retires, undoes or deletes).
 * moved verbatim out of memory-routes.ts (paths, bodies, answers and error text unchanged). Routes:
 *   GET    /api/experience?cwd=                     → ExperienceResponse
 *   PUT    /api/experience/settings {enabled?, autoRetire?}
 *   POST   /api/experience/:id/promote|retire|rollback
 *   PATCH  /api/experience/:id {title?, text?}
 *   DELETE /api/experience/:id {reason?}
 *   POST   /api/experience/tombstones/:id/restore
 *   GET    /api/experience/export?cwd=&statuses=
 *   POST   /api/experience/import                   → ExperienceImportResponse
 *   PATCH  /api/experience/tombstones/:id {reason}
 *   DELETE /api/experience/tombstones/:id
 */
import path from 'node:path'
import {
  loadSettings,
  deleteExperience,
  editExperience,
  ExperienceError,
  experienceFile,
  experienceReady,
  experienceRuns,
  EXPERIENCE_MIN_RUNS,
  forgetTombstone,
  setTombstoneReason,
  type ExperienceTombstone,
  loadExperience,
  promoteExperience,
  exportExperience,
  importExperience,
  approveImportedExperience,
  ExperienceImportError,
  restoreExperience,
  retireExperience,
  rollbackExperience,
  saveExperienceSetting,
  experienceHarm,
  experienceRetiredWhy,
  experienceUndoable,
  EXPERIENCE_HARM_MIN_FAILS,
  EXPERIENCE_HARM_RATIO,
  type ExperienceItem,
} from '@ode/core'
import type { Hono } from 'hono'
import type { ExperienceEntry, ExperienceTombstoneEntry, ExperienceResponse, ExperienceImportBody, ExperienceImportResponse } from './protocol'

export function memoryExperienceRoutes(app: Hono, d: { home: string; memoryChanged: () => void; absCwd: (v: unknown) => string | undefined | false }) {
  const { home, memoryChanged, absCwd } = d
  /** Settings → Experience — lessons from successful runs; only the user approves, retires, undoes or deletes */
  const inFolder = (cwd: string | undefined, p: string | undefined) => !!cwd && !!p && (cwd === p || cwd.startsWith(p.endsWith(path.sep) ? p : p + path.sep))
  const expEntry = (i: ExperienceItem, cwd?: string): ExperienceEntry => {
    const undone = new Set(i.history.map((h) => h.undoes).filter((n): n is number => typeof n === 'number'))
    return {
      id: i.id,
      kind: i.kind,
      title: i.title,
      text: i.text,
      ...(i.skillName ? { skillName: i.skillName } : {}),
      ...(i.skillFile ? { skillFile: i.skillFile } : {}),
      ...(i.target ? { target: i.target } : {}),
      ...(i.origin ? { origin: i.origin } : {}),
      scope: i.scope,
      ...(i.project ? { project: i.project } : {}),
      status: i.status,
      runs: experienceRuns(i),
      ready: experienceReady(i),
      evidence: i.evidence,
      uses: i.uses,
      history: i.history.map((h) => ({ at: h.at, action: h.action, by: h.by, ...(h.sessionId ? { sessionId: h.sessionId } : {}), ...(h.reason ? { reason: h.reason } : {}), ...(h.auto ? { auto: h.auto } : {}) })),
      canUndo: i.history.some((h, k) => experienceUndoable(h) && !undone.has(k)),
      ...(() => {
        // how chats that used it ended since it became active, and why it was retired
        const h = experienceHarm(i)
        const why = experienceRetiredWhy(i)
        return { ...(h.failed || h.ok ? { outcomes: { failed: h.failed, ok: h.ok, loop: h.loop, maxSteps: h.maxSteps, harmful: h.harmful } } : {}), ...(why ? { retired: why } : {}) }
      })(),
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      ...(i.promotedAt ? { promotedAt: i.promotedAt } : {}),
      ...(cwd ? { applies: i.scope === 'user' || inFolder(cwd, i.project) } : {}),
      ...(i.imported ? { imported: i.imported } : {}),
    }
  }
  const tombEntry = (t: ExperienceTombstone): ExperienceTombstoneEntry => ({ id: t.id, kind: t.kind, title: t.title, scope: t.scope, ...(t.project ? { project: t.project } : {}), deletedAt: t.deletedAt, ...(t.reason ? { reason: t.reason, reasonBy: t.reasonBy ?? 'user' } : {}) })
  const expRank = (e: ExperienceEntry) => (e.ready ? 0 : e.status === 'active' ? 1 : e.status === 'candidate' ? 2 : 3)
  const expFail = (c: { json: (b: unknown, s: 400 | 404 | 409) => Response }, e: unknown) =>
    e instanceof ExperienceError ? c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : e.code === 'conflict' || e.code === 'not-ready' || e.code === 'nothing-to-undo' ? 409 : 400) : c.json({ error: (e as Error).message }, 400)
  app.get('/api/experience', (c) => {
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const d = loadExperience(home)
    const items = d.items.map((i) => expEntry(i, cwd)).sort((a, b) => expRank(a) - expRank(b) || b.updatedAt.localeCompare(a.updatedAt))
    const tombstones = [...d.tombstones].reverse().map((t) => tombEntry(t))
    const s = loadSettings(home, home)
    const res: ExperienceResponse = { enabled: s.experience?.enabled ?? true, autoRetire: s.experience?.autoRetire ?? true, harm: { minFails: EXPERIENCE_HARM_MIN_FAILS, ratio: EXPERIENCE_HARM_RATIO }, memoryEnabled: s.memory?.enabled ?? true, minRuns: EXPERIENCE_MIN_RUNS, items, tombstones, file: experienceFile(home) }
    return c.json(res)
  })
  app.put('/api/experience/settings', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; autoRetire?: unknown }
    if (b.enabled === undefined && b.autoRetire === undefined) return c.json({ error: 'enabled must be true or false' }, 400)
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
    if (b.autoRetire !== undefined && typeof b.autoRetire !== 'boolean') return c.json({ error: 'autoRetire must be true or false' }, 400)
    try {
      saveExperienceSetting(home, { ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}), ...(typeof b.autoRetire === 'boolean' ? { autoRetire: b.autoRetire } : {}) })
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
    memoryChanged()
    const now = loadSettings(home, home).experience
    return c.json({ enabled: now?.enabled ?? true, autoRetire: now?.autoRetire ?? true })
  })
  const expAction = (name: 'promote' | 'retire' | 'rollback', fn: (id: string, b: Record<string, unknown>) => unknown) =>
    app.post(`/api/experience/:id/${name}`, async (c) => {
      const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
      try {
        const r = fn(c.req.param('id'), b) as ExperienceItem | { item: ExperienceItem; undid: string }
        memoryChanged()
        return 'undid' in r ? c.json({ item: expEntry(r.item), undid: r.undid }) : c.json({ item: expEntry(r), ...((r as { skillKept?: boolean }).skillKept ? { skillKept: true } : {}) })
      } catch (e) {
        return expFail(c, e)
      }
    })
  expAction('promote', (id, b) => promoteExperience(home, id, { force: b.force === true }))
  expAction('retire', (id, b) => retireExperience(home, id, new Date(), typeof b.reason === 'string' ? b.reason : undefined))
  expAction('rollback', (id) => rollbackExperience(home, id))
  app.patch('/api/experience/:id', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { title?: unknown; text?: unknown }
    if ((b.title !== undefined && typeof b.title !== 'string') || (b.text !== undefined && typeof b.text !== 'string')) return c.json({ error: 'title and text must be strings' }, 400)
    try {
      const i = editExperience(home, c.req.param('id'), { ...(b.title !== undefined ? { title: b.title as string } : {}), ...(b.text !== undefined ? { text: b.text as string } : {}) })
      memoryChanged()
      return c.json({ item: expEntry(i) })
    } catch (e) {
      return expFail(c, e)
    }
  })
  app.delete('/api/experience/:id', async (c) => {
    // an optional `{reason}` body (≤ 200 chars) is kept on the tombstone and shown to the agent
    const b = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    if (b.reason !== undefined && b.reason !== null && typeof b.reason !== 'string') return c.json({ error: 'reason must be text' }, 400)
    try {
      const r = deleteExperience(home, c.req.param('id'), new Date(), typeof b.reason === 'string' ? b.reason : undefined)
      memoryChanged()
      return c.json({ ok: true, skillKept: r.skillKept, tombstone: tombEntry(r.tombstone) })
    } catch (e) {
      return expFail(c, e)
    }
  })
  app.post('/api/experience/tombstones/:id/restore', (c) => {
    try {
      const i = restoreExperience(home, c.req.param('id'))
      memoryChanged()
      return c.json({ item: expEntry(i) })
    } catch (e) {
      return expFail(c, e)
    }
  })
  /** lessons as a file (default: active ones everywhere; `cwd` = only those that apply there; `statuses=active,candidate,retired`) */
  app.get('/api/experience/export', (c) => {
    const cwd = absCwd(c.req.query('cwd'))
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const st = (c.req.query('statuses') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    if (st.some((x) => x !== 'active' && x !== 'candidate' && x !== 'retired')) return c.json({ error: 'statuses must be active, candidate and/or retired' }, 400)
    return c.json(exportExperience(home, { ...(cwd ? { cwd } : {}), ...(st.length ? { statuses: st as Array<'active' | 'candidate' | 'retired'> } : {}) }))
  })
  /** bring lessons in (they arrive as candidates; `approve` approves the ready ones) */
  app.post('/api/experience/import', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<ExperienceImportBody>
    if (typeof b.text !== 'string') return c.json({ error: 'text must be the file contents' }, 400)
    const cwd = absCwd(b.cwd)
    if (cwd === false) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (b.into !== undefined && (typeof b.into !== 'string' || !path.isAbsolute(b.into))) return c.json({ error: 'into must be an absolute path' }, 400)
    if ((b.dryRun !== undefined && typeof b.dryRun !== 'boolean') || (b.approve !== undefined && typeof b.approve !== 'boolean')) return c.json({ error: 'dryRun and approve must be true or false' }, 400)
    try {
      const r = importExperience(home, b.text, { ...(cwd ? { cwd } : {}), ...(b.into ? { into: b.into } : {}), dryRun: b.dryRun === true })
      const ap = !r.dryRun && b.approve ? approveImportedExperience(home, r.added) : undefined
      if (!r.dryRun && r.added.length) memoryChanged()
      const live = ap ? new Map(ap.approved.map((i) => [i.id, i])) : undefined
      const res: ExperienceImportResponse = {
        ...r,
        added: r.added.map((i) => expEntry(live?.get(i.id) ?? i, cwd || undefined)),
        ...(ap ? { approved: ap.approved.map((i) => i.id), approveFailed: ap.failed } : {}),
      }
      return c.json(res, r.dryRun || !r.added.length ? 200 : 201)
    } catch (e) {
      if (e instanceof ExperienceImportError) return c.json({ error: e.message, code: e.code }, e.code === 'too-big' ? 413 : 400)
      return expFail(c, e)
    }
  })
  /** give a deleted lesson a reason (shown to the agent) or clear it with `{reason: null}` / '' */
  app.patch('/api/experience/tombstones/:id', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    if (!('reason' in b) || (b.reason !== null && typeof b.reason !== 'string')) return c.json({ error: 'reason must be text or null' }, 400)
    try {
      const t = setTombstoneReason(home, c.req.param('id'), b.reason as string | null)
      memoryChanged()
      return c.json({ tombstone: tombEntry(t) })
    } catch (e) {
      return expFail(c, e)
    }
  })
  app.delete('/api/experience/tombstones/:id', (c) => (forgetTombstone(home, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'No such deleted experience', code: 'not-found' }, 404)))
}
