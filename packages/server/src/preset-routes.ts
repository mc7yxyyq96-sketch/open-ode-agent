/**
 * PS-a 预设 routes. A preset sets model + mode + instructions + tool groups off + reasoning effort for a chat. Switching
 * is planned first (`/preview` lists every change and what was refused) and applied only with the plan's `key`, so no
 * app switches a running chat without showing the diff. Mode / model / effort go through the chat's own PATCH (same
 * checks and `session.updated` event); instructions and tool groups are stored on the chat as a
 * snapshot. Nothing here turns on Full access, Auto-review or any other risk switch.
 */
import {
  deleteUserPreset,
  findPreset,
  loadChatPresets,
  planPreset,
  presetFromChat,
  presetSystemText,
  presetToolAllow,
  PRESET_DESCRIPTION_MAX,
  PRESET_INSTRUCTIONS_MAX,
  PRESET_NAME_MAX,
  PRESET_TOOL_GROUPS,
  saveUserPreset,
  USER_PRESETS_MAX,
  type ChatSettingsNow,
  type PresetPlanCtx,
  type Session,
  type SessionOptions,
  type SessionPreset,
  type SessionStore,
  type ThinkingLevel,
} from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { ConfigResponse } from './protocol'
import type { ApplyPresetBody, PresetPreviewResponse, PresetsResponse, SavePresetBody, SessionPresetResponse } from './protocol-presets'

export interface PresetDeps {
  home: string
  store: SessionStore
  getLive: (id: string) => LiveSession | undefined
  ensureSession: (l: LiveSession) => Promise<Session>
  config: () => ConfigResponse
}

/** createSession options for a chat's preset */
export function presetSessionOpts(l: LiveSession, store: SessionStore): Partial<SessionOptions> {
  if (l.chatPreset === undefined) l.chatPreset = store.get(l.id)?.meta.preset ?? null
  const allow = presetToolAllow(l.chatPreset?.toolsOff)
  return {
    ...(allow ? { toolAllow: allow } : {}),
    ...(l.chatPreset?.instructions ? { systemExtra: () => presetSystemText(l.chatPreset ?? undefined) } : {}),
  }
}

/** what the chat runs with now (the parts a preset can set) */
export function chatNow(l: LiveSession, store: SessionStore): ChatSettingsNow {
  if (l.chatPreset === undefined) l.chatPreset = store.get(l.id)?.meta.preset ?? null
  const p = l.chatPreset
  return { model: `${l.provider}/${l.model}`, mode: l.mode, ...(l.thinking ? { thinking: l.thinking } : {}), ...(p?.instructions ? { instructions: p.instructions } : {}), toolsOff: p?.toolsOff ?? [], ...(p ? { preset: p.id } : {}) }
}

/** model availability and effort levels from the providers the app lists */
export function presetCtx(cfg: ConfigResponse): PresetPlanCtx {
  const split = (m: string) => [m.slice(0, m.indexOf('/')), m.slice(m.indexOf('/') + 1)] as const
  const prov = (id: string) => cfg.providers.find((p) => p.id === id)
  return {
    hasModel: (m) => {
      const [pid, mid] = split(m)
      const p = prov(pid)
      return !!p && (p.available || p.id === 'mock') && p.reachable !== false && p.models.includes(mid)
    },
    codingModel: (pid) => prov(pid)?.codingModel,
    levels: (m) => {
      const [pid, mid] = split(m)
      const p = prov(pid)
      return p ? ((p.modelThinking?.[mid] ?? p.thinking) as ThinkingLevel[]) : undefined
    },
  }
}

const bad = (error: string) => ({ error })

export function presetRoutes(app: Hono, d: PresetDeps) {
  const cwdFor = (q: { cwd?: string; session?: string }) => {
    if (q.session) return d.getLive(q.session)?.cwd
    return q.cwd || d.home
  }
  const view = (cwd: string): PresetsResponse => {
    const r = loadChatPresets(cwd, d.home)
    return {
      presets: r.presets,
      ...(r.ceiling ? { ceiling: r.ceiling } : {}),
      groups: PRESET_TOOL_GROUPS.map((g) => ({ id: g.id, label: g.label })),
      errors: r.errors,
      dropped: r.dropped.map(({ file, ...x }) => ({ ...x, where: file === r.files.project ? ('project' as const) : ('user' as const) })),
      limits: { name: PRESET_NAME_MAX, description: PRESET_DESCRIPTION_MAX, instructions: PRESET_INSTRUCTIONS_MAX, presets: USER_PRESETS_MAX },
    }
  }

  app.get('/api/presets', (c) => {
    const cwd = cwdFor({ cwd: c.req.query('cwd'), session: c.req.query('session') })
    if (!cwd) return c.json(bad('not found'), 404)
    return c.json(view(cwd))
  })

  app.post('/api/presets', async (c) => {
    const b = (await c.req.json().catch(() => null)) as SavePresetBody | null
    if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json(bad('bad json'), 400)
    let raw: Record<string, unknown> = { ...b }
    let dropped: Array<{ key: string; reason: string }> = []
    if (b.fromSession !== undefined) {
      const l = typeof b.fromSession === 'string' ? d.getLive(b.fromSession) : undefined
      if (!l) return c.json(bad('not found'), 404)
      const r = presetFromChat(chatNow(l, d.store), typeof b.name === 'string' ? b.name : '', typeof b.description === 'string' ? b.description : undefined)
      raw = r.raw
      dropped = r.dropped
    }
    const r = saveUserPreset(d.home, raw)
    if ('error' in r) return c.json({ error: r.error, code: r.code }, r.code === 'builtin' ? 409 : 400)
    return c.json({ ok: true, preset: r.preset, replaced: r.replaced, dropped: [...dropped, ...r.dropped.filter((x) => x.key !== 'fromSession')] })
  })

  app.delete('/api/presets/:name', (c) => {
    const name = decodeURIComponent(c.req.param('name'))
    const p = findPreset(loadChatPresets(d.home, d.home).presets, name)
    if (p?.source === 'builtin') return c.json(bad('built-in presets cannot be deleted'), 409)
    return deleteUserPreset(d.home, name) ? c.json({ ok: true }) : c.json(bad('no such preset of yours'), 404)
  })

  app.get('/api/sessions/:id/preset', (c) => {
    const l = d.getLive(c.req.param('id'))
    if (!l) return c.json(bad('not found'), 404)
    return c.json({ now: chatNow(l, d.store), ...(l.chatPreset ? { preset: l.chatPreset } : {}) } satisfies SessionPresetResponse)
  })

  const plan = (l: LiveSession, key: unknown) => {
    if (typeof key !== 'string' || !key.trim()) return { error: 'name a preset' as const }
    const loaded = loadChatPresets(l.cwd, d.home)
    const preset = findPreset(loaded.presets, key)
    if (!preset) return { error: 'no such preset' as const }
    const now = chatNow(l, d.store)
    const p = planPreset(now, preset, { ...presetCtx(d.config()), ...(loaded.ceiling ? { ceiling: loaded.ceiling } : {}) })
    const fresh = (d.store.get(l.id)?.messages.length ?? 0) === 0
    const res: PresetPreviewResponse = { preset: p.preset, now, next: p.next, changes: p.changes, blocked: p.blocked, key: p.key, fresh }
    return { plan: p, res }
  }

  app.post('/api/sessions/:id/preset/preview', async (c) => {
    const l = d.getLive(c.req.param('id'))
    if (!l) return c.json(bad('not found'), 404)
    const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Partial<ApplyPresetBody>
    const r = plan(l, b.preset)
    if ('error' in r) return c.json(bad(r.error!), r.error === 'no such preset' ? 404 : 400)
    return c.json(r.res)
  })

  app.post('/api/sessions/:id/preset', async (c) => {
    const l = d.getLive(c.req.param('id'))
    if (!l) return c.json(bad('not found'), 404)
    const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Partial<ApplyPresetBody>
    if (l.busy) return c.json(bad('cannot switch presets during a turn'), 409)
    const r = plan(l, b.preset)
    if ('error' in r) return c.json(bad(r.error!), r.error === 'no such preset' ? 404 : 400)
    // the diff must have been shown: only the plan the client previewed is applied (a chat with no messages yet may skip it)
    if (b.key !== r.plan.key && !(b.key === undefined && r.res.fresh)) return c.json({ error: 'the chat or the preset changed since the preview; look at the changes again', code: 'stale', preview: r.res }, 409)
    const prev = l.chatPreset ?? null
    const record: SessionPreset = { ...r.plan.record, at: new Date().toISOString() }
    const toolsMoved = (prev?.toolsOff ?? []).join(',') !== (record.toolsOff ?? []).join(',')
    l.chatPreset = record
    const patch = { ...r.plan.patch }
    const rebuilt = patch.provider !== undefined || patch.model !== undefined || patch.thinking !== undefined
    if (Object.keys(r.plan.patch).length) {
      const res = await app.request(`/api/sessions/${encodeURIComponent(l.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: c.req.header('authorization') ?? '', host: c.req.header('host') ?? 'localhost' },
        body: JSON.stringify(patch),
      })
      if (!res.ok) {
        l.chatPreset = prev
        const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
        return c.json({ ...j, error: typeof j.error === 'string' ? j.error : 'could not switch' }, res.status as 400)
      }
    }
    d.store.updateMeta(l.id, { preset: record })
    if (toolsMoved && !rebuilt) {
      l.session = undefined
      await d.ensureSession(l).catch(() => {})
    }
    return c.json({ ok: true, preset: record, changes: r.plan.changes, blocked: r.plan.blocked, now: chatNow(l, d.store) })
  })

  // 不用预设: the chat keeps its mode / model / effort; the preset's instructions and tool limits go away
  app.delete('/api/sessions/:id/preset', async (c) => {
    const l = d.getLive(c.req.param('id'))
    if (!l) return c.json(bad('not found'), 404)
    if (l.busy) return c.json(bad('cannot switch presets during a turn'), 409)
    chatNow(l, d.store)
    const hadTools = !!l.chatPreset?.toolsOff?.length
    l.chatPreset = null
    d.store.updateMeta(l.id, { preset: undefined })
    if (hadTools) {
      l.session = undefined
      await d.ensureSession(l).catch(() => {})
    }
    return c.json({ ok: true, now: chatNow(l, d.store) })
  })
}
