import { checkWorkFile, previewWorkFile, workLibrary, saveWorkLesson, workLessonChange, workLessons, z, type SessionStore, type WorkLesson } from '@ode/core'
import { saveWorkBaseline, workBaselineChange, workBaselines } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import { waitForSessionRebuild } from './live-session-runtime'

const query = z.strictObject({
  q: z.string().max(500).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(50).optional(),
})
const check = z.strictObject({ reference: z.string().min(1).max(260), path: z.string().min(1).max(85) })

const preview = check.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.number().int().min(1).max(5000).optional(),
  sheet: z.string().min(1).max(64).optional(),
})

/** Do not put queries, paths or references in request URLs. Never create an
 * LLM client or start a turn just to inspect an existing project. */
export function workLibraryRoutes(app: Hono, store: SessionStore, getLive: (id: string) => LiveSession | undefined,
  permitted: (l: LiveSession, file?: string, lessons?: boolean) => boolean) {
  const available = (l: LiveSession, file?: string) => permitted(l, file) &&
    (!l.session || l.session.canReadWorkLibrary(file))

  const lessonsEnabled = (l: LiveSession) => permitted(l, undefined, true) && (!l.session ||
    (l.session.experience && l.session.canReadWorkLibrary()))

  app.on(['GET', 'POST'], '/api/sessions/:id/work-baselines', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    const change = c.req.method === 'POST'
      ? workBaselineChange.safeParse(await c.req.json().catch(() => null)) : undefined
    if (change && !change.success) return c.json({ error: 'Invalid baseline selection.' }, 400)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    const access = new Map<string, boolean>()
    const canRead = (absolute: string) => {
      if (!access.has(absolute)) access.set(absolute, available(l, absolute))
      return access.get(absolute)!
    }
    if (change) {
      if (!lessonsEnabled(l)) return c.json({ error: 'Baselines unavailable.' }, 403)
      if (!saveWorkBaseline(store, id, true, change.data, canRead))
        return c.json({ error: 'This baseline is no longer available or has changed.', code: 'baseline_conflict' }, 409)
    }
    return c.json(workBaselines(store, id, lessonsEnabled(l), canRead))
  })

  app.get('/api/sessions/:id/work-lessons', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    return c.json(workLessons(store, id, lessonsEnabled(l)))
  })

  app.post('/api/sessions/:id/work-lessons', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const change = workLessonChange.safeParse(await c.req.json().catch(() => null))
    if (!change.success) return c.json({ error: 'Invalid lesson or sensitive content.' }, 400)
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    if (!lessonsEnabled(l)) return c.json({ error: 'Lessons unavailable.' }, 403)
    let matches: WorkLesson[] = []
    if (!saveWorkLesson(store, id, true, change.data, items => { matches = items })) {
      if (matches.length) return c.json({
        code: 'lesson_overlap', error: 'Review existing notes on this topic before replacing them.',
        lessonConflicts: matches.map(({ id, revision, title, text }) => ({ id, revision, title, text })),
      }, 409)
      return c.json({ error: 'This correction is no longer available or has changed.', code: 'lesson_conflict' }, 409)
    }
    return c.json(workLessons(store, id, lessonsEnabled(l)))
  })

  app.post('/api/sessions/:id/work-library', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const parsed = query.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid work query.' }, 400)
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    return c.json(workLibrary(store, id, available(l), parsed.data))
  })

  app.post('/api/sessions/:id/work-library/preview', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const parsed = preview.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid preview request.' }, 400)
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    const canRead = (absolute: string) => available(l, absolute)
    return c.json(available(l) ? await previewWorkFile(store, id, parsed.data, canRead, c.req.raw.signal)
      : { state: 'unavailable' })
  })

  app.post('/api/sessions/:id/work-library/check', async c => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    const parsed = check.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid file check.' }, 400)
    const l = getLive(id)
    if (!l) return c.json({ error: 'not found' }, 404)
    await waitForSessionRebuild(l)
    if (store.get(id)?.meta.cwd !== l.cwd) return c.json({ error: 'not found' }, 404)
    const canRead = (absolute: string) => available(l, absolute)
    const state = available(l) ? await checkWorkFile(store, id, parsed.data.reference, parsed.data.path, canRead, c.req.raw.signal) : 'unavailable'
    return c.json({ state })
  })
}
