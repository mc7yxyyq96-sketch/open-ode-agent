import path from 'node:path'
import {
  SkillLibraryError,
  createSkill,
  createSkillFromChat,
  draftSkillFromChat,
  editSkill,
  exportSkill,
  importSkill,
  listSkillLibrary,
  previewSkillImport,
  readSkill,
  listTrashedSkills,
  purgeTrashedSkill,
  restoreTrashedSkill,
  SKILL_TRASH_DAYS,
  SKILL_TRASH_MAX,
  trashSkill,
  scanImportableSkills,
  setBuiltinSkillEnabled,
  setBuiltinSkillsEnabled,
  viewSkill,
  type SkillInfo,
} from '@ode/core'
import type { Hono } from 'hono'
import { SKILL_BUILTIN_BULK_MAX, type SkillBuiltinBulkBody, type SkillRemoveResponse, type SkillTrashResponse, type SkillTrashRestoreBody, type SkillTrashRestoreResponse } from './protocol-skills'
import type { LibrarySkillSummary, SkillBuiltinBody, SkillCreateBody, SkillEditBody, SkillExportBody, SkillFromChatBody, SkillImportBody, SkillLibraryResponse, SkillViewResponse } from './protocol'

/** Skills library (BL-382a / BL-386 / BL-388): layers, create / edit / view / from-chat / remove, import (preview first) and export, switch built-ins */
export interface SkillLibraryRoutesDeps {
  home: string
  /** test / embed override of the skill folders (same meaning as createApp's `skillDirs`) */
  dirs?: string[]
  /** skills that come from enabled plugins for a folder */
  pluginSkills: (cwd: string) => SkillInfo[]
}

const scopeOf = (v: unknown): 'user' | 'project' | undefined => (v === 'user' || v === 'project' ? v : undefined)

export function skillLibraryRoutes(app: Hono, d: SkillLibraryRoutesDeps) {
  const { home } = d
  const expand = (p: string) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p)
  const cwdOf = (v: unknown): string | undefined => (typeof v === 'string' && path.isAbsolute(v) ? path.resolve(v) : undefined)
  const fail = (c: any, e: unknown) => c.json({ error: String((e as Error)?.message ?? e) }, e instanceof SkillLibraryError ? 400 : 500)
  // BL-388: treat [] like unset — remote tests pass skillDirs:[] to keep chats bare, but the library still needs built-ins
  const dirs = d.dirs?.length ? { dirs: d.dirs } : {}

  app.get('/api/skills/library', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const skills: LibrarySkillSummary[] = listSkillLibrary({ cwd, home, ...dirs, plugins: d.pluginSkills(cwd) }).map((s) => ({
      name: s.name,
      description: s.description,
      path: s.path,
      layer: s.layer,
      ...(s.shadowedBy ? { shadowedBy: s.shadowedBy } : {}),
      enabled: s.enabled,
      removable: (s.layer === 'user' || s.layer === 'project') && !!s.path,
      editable: s.editable,
      ...(s.version != null ? { version: s.version } : {}),
      ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
    }))
    const res: SkillLibraryResponse = { skills, importable: scanImportableSkills({ cwd, home }) }
    return c.json(res)
  })

  app.post('/api/skills/library', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillCreateBody>
    const cwd = cwdOf(b.cwd)
    const scope = scopeOf(b.scope)
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (!scope) return c.json({ error: 'scope must be "user" or "project"' }, 400)
    if (typeof b.name !== 'string' || typeof b.description !== 'string' || typeof b.body !== 'string') return c.json({ error: 'name, description and body must be strings' }, 400)
    try {
      const r = createSkill({ scope, name: b.name, description: b.description, body: b.body, cwd, home })
      return c.json({ path: r.path, name: b.name, version: r.version, updatedAt: r.updatedAt }, 201)
    } catch (e) {
      return fail(c, e)
    }
  })

  /** BL-386: read one editable skill for the edit form */
  app.get('/api/skills/library/item', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    const scope = scopeOf(c.req.query('scope'))
    const name = c.req.query('name') ?? ''
    if (!cwd || !scope) return c.json({ error: 'cwd (absolute) and scope (user | project) are required' }, 400)
    try {
      return c.json(readSkill({ scope, name, cwd, home }))
    } catch (e) {
      return fail(c, e)
    }
  })

  /** BL-388: view any layer's body (built-ins work even when switched off) */
  app.get('/api/skills/library/view', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    const name = c.req.query('name') ?? ''
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    try {
      const res: SkillViewResponse = viewSkill({ name, cwd, home, ...dirs, plugins: d.pluginSkills(cwd) })
      return c.json(res)
    } catch (e) {
      return fail(c, e)
    }
  })

  /** BL-386: edit in place (rename / description / body); bumps version */
  app.put('/api/skills/library', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillEditBody>
    const cwd = cwdOf(b.cwd)
    const scope = scopeOf(b.scope)
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (!scope) return c.json({ error: 'scope must be "user" or "project"' }, 400)
    if (typeof b.name !== 'string' || !b.name.trim()) return c.json({ error: 'name must be a string' }, 400)
    if (b.description !== undefined && typeof b.description !== 'string') return c.json({ error: 'description must be a string' }, 400)
    if (b.body !== undefined && typeof b.body !== 'string') return c.json({ error: 'body must be a string' }, 400)
    if (b.newName !== undefined && typeof b.newName !== 'string') return c.json({ error: 'newName must be a string' }, 400)
    try {
      const r = editSkill({
        scope,
        name: b.name,
        cwd,
        home,
        ...(b.description !== undefined ? { description: b.description } : {}),
        ...(b.body !== undefined ? { body: b.body } : {}),
        ...(b.newName !== undefined ? { newName: b.newName } : {}),
      })
      return c.json({ path: r.path, name: r.name, version: r.version, updatedAt: r.updatedAt })
    } catch (e) {
      return fail(c, e)
    }
  })

  /** BL-386: draft (and optionally save) a skill from chat selection / last reply */
  app.post('/api/skills/from-chat', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillFromChatBody>
    const cwd = cwdOf(b.cwd)
    const scope = scopeOf(b.scope) ?? 'user'
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (typeof b.text !== 'string') return c.json({ error: 'text must be a string' }, 400)
    try {
      if (b.save === true) {
        const r = createSkillFromChat({
          scope,
          text: b.text,
          cwd,
          home,
          ...(typeof b.name === 'string' ? { name: b.name } : {}),
          ...(typeof b.description === 'string' ? { description: b.description } : {}),
          force: b.force === true,
        })
        return c.json({ draft: r.draft, saved: { path: r.path, name: r.name, version: r.version, updatedAt: r.updatedAt } }, 201)
      }
      const draft = draftSkillFromChat(b.text)
      if (typeof b.name === 'string' && b.name.trim()) draft.name = b.name.trim()
      if (typeof b.description === 'string' && b.description.trim()) draft.description = b.description.trim()
      return c.json({ draft })
    } catch (e) {
      return fail(c, e)
    }
  })

  app.delete('/api/skills/library', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    const scope = scopeOf(c.req.query('scope'))
    const name = c.req.query('name') ?? ''
    if (!cwd || !scope) return c.json({ error: 'cwd (absolute) and scope (user | project) are required' }, 400)
    try {
      // BL-395j: into the trash, not deleted
      const t = trashSkill({ scope, name, cwd, home })
      return c.json({ ok: true, ...(t ? { trashed: { id: t.id, name: t.name } } : {}) } satisfies SkillRemoveResponse)
    } catch (e) {
      return fail(c, e)
    }
  })

  // BL-395j: removed / replaced skills — list, restore, delete for good
  app.get('/api/skills/trash', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const items = listTrashedSkills({ home, cwd }).map(({ project: _p, ...x }) => x)
    return c.json({ items, max: SKILL_TRASH_MAX, days: SKILL_TRASH_DAYS } satisfies SkillTrashResponse)
  })
  app.post('/api/skills/trash/restore', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillTrashRestoreBody>
    const cwd = cwdOf(b.cwd)
    if (!cwd || typeof b.id !== 'string') return c.json({ error: 'cwd (absolute) and id are required' }, 400)
    // only entries this place lists (your skills + this project's)
    if (!listTrashedSkills({ home, cwd }).some((x) => x.id === b.id)) return c.json({ error: 'That skill is no longer in the trash.' }, 404)
    try {
      const r = restoreTrashedSkill({ id: b.id, home })
      return c.json({ name: r.name, scope: r.scope } satisfies SkillTrashRestoreResponse)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.delete('/api/skills/trash', (c) => {
    const cwd = cwdOf(c.req.query('cwd'))
    const id = c.req.query('id') ?? ''
    if (!cwd || !id) return c.json({ error: 'cwd (absolute) and id are required' }, 400)
    if (!listTrashedSkills({ home, cwd }).some((x) => x.id === id)) return c.json({ error: 'That skill is no longer in the trash.' }, 404)
    try {
      purgeTrashedSkill({ id, home })
      return c.json({ ok: true })
    } catch (e) {
      return fail(c, e)
    }
  })

  const importBody = async (c: any) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillImportBody>
    const cwd = cwdOf(b.cwd)
    if (!cwd) return { error: 'cwd must be an absolute path' as const }
    if (typeof b.src !== 'string' || !b.src.trim()) return { error: 'src must be a skill folder (or its SKILL.md)' as const }
    if (b.name !== undefined && typeof b.name !== 'string') return { error: 'name must be a string' as const }
    return { b, cwd, src: expand(b.src.trim()) }
  }
  app.post('/api/skills/import/preview', async (c) => {
    const r = await importBody(c)
    if ('error' in r) return c.json({ error: r.error }, 400)
    try {
      return c.json(previewSkillImport(r.src, { cwd: r.cwd, home, ...dirs }))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/skills/import', async (c) => {
    const r = await importBody(c)
    if ('error' in r) return c.json({ error: r.error }, 400)
    const scope = scopeOf(r.b.scope) ?? 'user'
    try {
      const out = importSkill({ src: r.src, scope, cwd: r.cwd, home, ...(r.b.name ? { name: r.b.name } : {}), force: r.b.force === true })
      return c.json({ name: out.name, dir: out.dir, preview: out.preview }, 201)
    } catch (e) {
      return fail(c, e)
    }
  })


  app.post('/api/skills/export', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillExportBody>
    const cwd = cwdOf(b.cwd)
    if (!cwd) return c.json({ error: 'cwd must be an absolute path' }, 400)
    if (typeof b.name !== 'string' || typeof b.dest !== 'string') return c.json({ error: 'name and dest must be strings' }, 400)
    try {
      return c.json(exportSkill({ name: b.name, dest: expand(b.dest.trim()), cwd, home, ...dirs, plugins: d.pluginSkills(cwd), force: b.force === true }))
    } catch (e) {
      return fail(c, e)
    }
  })

  /** BL-395g: several built-ins on / off in one write (library bulk); unknown name → 400 and nothing changes */
  app.put('/api/skills/builtin', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillBuiltinBulkBody>
    if (typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be a boolean' }, 400)
    if (!Array.isArray(b.names) || !b.names.length || b.names.some((n) => typeof n !== 'string')) return c.json({ error: 'names must be a list of skill names' }, 400)
    if (b.names.length > SKILL_BUILTIN_BULK_MAX) return c.json({ error: `at most ${SKILL_BUILTIN_BULK_MAX} skills at once` }, 400)
    try {
      return c.json({ ok: true, ...setBuiltinSkillsEnabled(b.names, b.enabled, home) })
    } catch (e) {
      return fail(c, e)
    }
  })

  app.put('/api/skills/builtin/:name', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<SkillBuiltinBody>
    if (typeof b.enabled !== 'boolean') return c.json({ error: 'enabled must be a boolean' }, 400)
    try {
      setBuiltinSkillEnabled(c.req.param('name'), b.enabled, home)
      return c.json({ ok: true })
    } catch (e) {
      return fail(c, e)
    }
  })
}
