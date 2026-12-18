/** /api/connections routes. Keys stay in `keys` (memory) or the environment; responses never carry them. */
import {
  registerSecret,
  addConnection,
  checkConnectionModel,
  connectionProviderId,
  connectionResolver,
  recordUsage,
  usageCostUSD,
  connectionKey,
  ConnectionError,
  listConnections,
  applyRefresh,
  presetById,
  isRetiredChatModel,
  rewriteModelId,
  probeConnection,
  removeConnection,
  updateConnection,
  keyHint,
  deployInfo,
  normalizeBaseURL,
  probeServer,
  thinkingKnobMemory,
  type Connection,
  type ConnectionKeys,
} from '@ode/core'
import type { Hono } from 'hono'
import { isCustomRelayConnection } from './session-helpers'
import type { ConnectionBody, ConnectionSummary, ConnectionsResponse, ConnectionTestResponse, ProbeKeyResponse, ServerInfoResponse } from './protocol'

export interface ConnectionRouteOptions {
  home: string
  env: NodeJS.ProcessEnv
  keys: ConnectionKeys
  fetch?: typeof globalThis.fetch
  usageFile: string | false
  spendNow(): { blocked: boolean }
  /** called after any change (the config's provider availability may change) */
  onChange?: () => void
}

export function summarizeConnection(c: Connection, keys: ConnectionKeys, env: NodeJS.ProcessEnv): ConnectionSummary {
  const k = connectionKey(c, keys, env)
  const builtin = presetById(c.preset)?.builtin
  return {
    id: c.id,
    name: c.name,
    preset: c.preset,
    protocol: c.protocol,
    baseURL: c.baseURL,
    ...(c.keyEnv ? { keyEnv: c.keyEnv } : {}),
    key: k.source,
    ...(k.source === 'stored' && k.key ? { keyHint: keyHint(k.key) } : {}),
    models: c.models,
    enabled: c.enabled,
    ...(builtin ? { builtin } : {}),
    // every connection with a key (or none needed) and an enabled model is in the picker
    usable: c.enabled && k.source !== 'missing' && (!!builtin || c.models.some((m) => m.enabled)),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    ...(c.refreshedAt ? { refreshedAt: c.refreshedAt } : {}),
    ...(c.deploy ? { deploy: c.deploy } : {}),
    ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
    ...(c.prices ? { prices: c.prices } : {}),
    ...(c.sessionAffinity !== undefined ? { sessionAffinity: c.sessionAffinity } : {}),
    ...((d) => ({ selfHosted: d.selfHosted, deployReason: d.reason }))(deployInfo(c, c.models.find((m) => m.enabled)?.id)),
  }
}

const fail = (c: any, e: any) => c.json({ error: String(e?.message ?? e) }, e instanceof ConnectionError ? e.status : 400)

export function connectionRoutes(app: Hono<any>, o: ConnectionRouteOptions) {
  const sum = (c: Connection) => summarizeConnection(c, o.keys, o.env)
  const find = (id: string) => listConnections(o.home).find((c) => c.id === id)
  const body = async (c: any) => (await c.req.json().catch(() => ({}))) as ConnectionBody

  app.get('/api/connections', (c) => {
    const res: ConnectionsResponse = { connections: listConnections(o.home).map(sum) }
    return c.json(res)
  })
  app.post('/api/connections', async (c) => {
    try {
      const r = addConnection(o.home, await body(c))
      o.onChange?.()
      return c.json({ connection: sum(r) }, 201)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.patch('/api/connections/:id', async (c) => {
    try {
      const r = updateConnection(o.home, c.req.param('id'), await body(c))
      o.onChange?.()
      return c.json({ connection: sum(r) })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.delete('/api/connections/:id', (c) => {
    try {
      const id = c.req.param('id')
      removeConnection(o.home, id)
      o.keys.delete(id)
      o.onChange?.()
      return c.json({ removed: id })
    } catch (e) {
      return fail(c, e)
    }
  })
  // test: list models with the saved settings only, so a key is never sent to an unsaved URL
  app.post('/api/connections/:id/test', async (c) => {
    const cur = find(c.req.param('id'))
    if (!cur) return c.json({ error: 'no such connection' }, 404)
    const r = await probeConnection(cur, connectionKey(cur, o.keys, o.env).key, { fetch: o.fetch })
    const res: ConnectionTestResponse = r
    return c.json(res)
  })
  // Explicitly requested inference, separate from free list/key checks. Recheck the daily cap between calls.
  const checking = new Set<string>()
  app.post('/api/connections/:id/model-check', async (c) => {
    const id = c.req.param('id')
    const saved = connectionResolver(o.home, o.keys, o.env)(id)
    if (!saved) return c.json({ error: 'no such connection' }, 404)
    const b = await c.req.json().catch(() => null)
    if (!b || Object.keys(b).length !== 1 || typeof b.model !== 'string' || !saved.models.includes(b.model))
      return c.json({ error: 'choose an enabled model' }, 400)
    if (!saved.enabled || saved.keySource === 'missing') return c.json({ error: 'connection unavailable' }, 400)
    if (checking.has(id)) return c.json({ error: 'check already running' }, 409)
    const provider = connectionProviderId(id)
    checking.add(id)
    try {
      const result = await checkConnectionModel(saved, b.model, {
        fetch: o.fetch, signal: c.req.raw.signal, blocked: () => o.spendNow().blocked,
        onUsage: (usage) => {
          if (!o.usageFile) return
          recordUsage(o.usageFile, {
            ...usage, at: new Date().toISOString(), source: 'server', pid: process.pid, provider, model: b.model,
            cwd: '', costUSD: usageCostUSD(provider, b.model, usage, listConnections(o.home)),
          })
        },
      })
      return c.json(result)
    } catch {
      return c.json({ error: 'model check failed' }, 500)
    } finally {
      checking.delete(id)
    }
  })
  // check a key while it is typed: the saved URL, the candidate key, nothing stored
  app.post('/api/connections/:id/probe-key', async (c) => {
    const cur = find(c.req.param('id'))
    if (!cur) return c.json({ error: 'no such connection' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as { key?: unknown }
    const key = typeof b.key === 'string' && b.key.trim() ? b.key.trim() : connectionKey(cur, o.keys, o.env).key
    if (!key) return c.json({ error: 'no key' }, 400)
    registerSecret(key)
    const r = await probeConnection(cur, key, { fetch: o.fetch })
    const models = isCustomRelayConnection(cur) ? [...new Set(r.models)] : [...new Set(r.models.filter((m) => !isRetiredChatModel(cur.preset, m)).map((m) => rewriteModelId(m, cur.preset)))]
    const res: ProbeKeyResponse = {
      ok: r.ok,
      ...(!r.ok && r.kind ? { kind: r.kind } : {}),
      ...(!r.ok && r.error ? { error: r.error.replace(/https?:\/\/[^\s)'"]+/g, 'the service').replace(/could not reach \S+/, 'could not reach the service') } : {}),
      models,
    }
    return c.json(res)
  })
  // probe a self-hosted server (kind, context length); the key goes only to the saved URL
  app.get('/api/connections/:id/server-info', async (c) => {
    const cur = find(c.req.param('id'))
    if (!cur) return c.json({ error: 'no such connection' }, 404)
    const model = c.req.query('model') || cur.models.find((m) => m.enabled)?.id || ''
    const key = connectionKey(cur, o.keys, o.env).key
    const base = normalizeBaseURL(cur.baseURL) ?? cur.baseURL
    const info = cur.protocol === 'openai-chat' ? await probeServer({ baseURL: base, ...(key ? { key } : {}) }, model, { fetch: o.fetch, fresh: c.req.query('fresh') === '1' }) : { kind: 'unknown' as const }
    const learned = thinkingKnobMemory(`${cur.id}\n${base}`)
    const res: ServerInfoResponse = { ...info, ...(model ? { model } : {}), ...learned }
    return c.json(res)
  })
  app.post('/api/connections/:id/refresh', async (c) => {
    const cur = find(c.req.param('id'))
    if (!cur) return c.json({ error: 'no such connection' }, 404)
    const key = connectionKey(cur, o.keys, o.env).key
    const r = await probeConnection(cur, key, { fetch: o.fetch })
    if (!r.ok) return c.json({ ...r } satisfies ConnectionTestResponse)
    try {
      const { connection, added } = applyRefresh(o.home, cur.id, r.models)
      o.onChange?.()
      const res: ConnectionTestResponse = { ...r, connection: sum(connection), added }
      return c.json(res)
    } catch (e) {
      return fail(c, e)
    }
  })
}


/**
 * Messages from the desktop main process over parentPort: `{ type: 'connection-keys', keys }` replaces
 * all keys (sent at start), `{ type: 'connection-key', id, key }` sets one (`key: null` clears it).
 * Returns false for anything else so other handlers can take it.
 */
export function applyKeyMessage(keys: ConnectionKeys, m: unknown, onChange?: () => void): boolean {
  const x = m as any
  if (x?.type === 'connection-keys' && x.keys && typeof x.keys === 'object') {
    keys.clear()
    for (const [id, k] of Object.entries(x.keys)) if (typeof k === 'string' && k) {
      keys.set(id, k)
      registerSecret(k)
    }
    onChange?.()
    return true
  }
  if (x?.type === 'connection-key' && typeof x.id === 'string') {
    if (typeof x.key === 'string' && x.key) {
      keys.set(x.id, x.key)
      registerSecret(x.key)
    } else keys.delete(x.id)
    onChange?.()
    return true
  }
  return false
}

export function keyMessageAck(m: unknown): { type: 'connection-keys-ack'; seq: number } | undefined {
  const seq = (m as { seq?: unknown } | null)?.seq
  return typeof seq === 'number' && Number.isFinite(seq) ? { type: 'connection-keys-ack', seq } : undefined
}
