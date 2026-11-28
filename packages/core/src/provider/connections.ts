/**
 * BL-050a: saved provider connections in `<home>/.ode/connections.json`.
 * The file never holds keys: a key is either in the environment (`keyEnv`) or kept by the desktop
 * app in the OS keychain and handed to the server in memory (`ConnectionKeys`).
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { keepUnreadableJson, readDataJson } from '../data-file-keep'
import type { ResolvedConnection } from './connection-model'
import { cleanConnPrices, type ConnPrices } from '../session/conn-price'
import { CONNECTION_PROTOCOLS, DEPLOY_MODES, isLocalURL, isOfficialVendorURL, isRetiredChatModel, isValidModelId, migrateModelList, modelsRequest, normalizeBaseURL, parseModelList, presetById, rewriteModelId, type ConnectionProtocol, type DeployMode } from './presets'

export interface ConnectionModel {
  id: string
  enabled: boolean
  /** optional context window override (tokens) for this model on this connection */
  contextWindow?: number
}

export interface Connection {
  id: string
  name: string
  preset: string
  protocol: ConnectionProtocol
  baseURL: string
  /** env var read when no key is stored */
  keyEnv?: string
  models: ConnectionModel[]
  enabled: boolean
  createdAt: string
  updatedAt: string
  /** last model refresh */
  refreshedAt?: string
  /** BL-282b: 'self-hosted' / 'cloud' chosen by the user; absent = decided from the URL and models */
  deploy?: Exclude<DeployMode, 'auto'>
  /** optional context window override (tokens) for models on this connection */
  contextWindow?: number
  /** INV-6d2: ¥ per 1M tokens the user pays on this connection (per model, or `*`), so its spend can be counted */
  prices?: ConnPrices
  /** BL-291: sticky session-affinity cache routing (default true when unset; false disables affinity headers & body keys) */
  sessionAffinity?: boolean
}

export interface ConnectionInput {
  name?: string
  preset?: string
  protocol?: ConnectionProtocol
  baseURL?: string
  keyEnv?: string | null
  models?: ConnectionModel[]
  enabled?: boolean
  /** BL-282b: 'auto' or null clears the choice */
  deploy?: DeployMode | null
  /** optional context window override (tokens); null clears it */
  contextWindow?: number | null
  /** INV-6d2: the connection's price table; null or {} clears it */
  prices?: ConnPrices | null
  /** BL-291: sticky session-affinity cache routing; null resets to default (true) */
  sessionAffinity?: boolean | null
}

/** In-memory keys by connection id (filled by the desktop main process; never written to disk here). */
export type ConnectionKeys = Map<string, string>

export class ConnectionError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message)
  }
}

const ENV_RE = /^[A-Z_][A-Z0-9_]{0,63}$/
const MAX_ANTHROPIC_MODEL_PAGES = 6

export const connectionsPath = (home: string) => path.join(home, '.ode', 'connections.json')

export function listConnections(home: string): Connection[] {
  try {
    const j = readDataJson(connectionsPath(home))
    const raw = Array.isArray(j?.connections) ? (j.connections as Connection[]).filter((c) => c && typeof c.id === 'string') : []
    // BL-MINIMAX-M3: rewrite retired model ids (e.g. MiniMax-M2 → MiniMax-M3.1-Flash) and persist once
    let dirty = false
    const list = raw.map((c) => {
      const m = migrateModelList(c.models ?? [], c.preset, c.baseURL)
      if (!m.changed) return c
      dirty = true
      return { ...c, models: m.models as ConnectionModel[] }
    })
    if (dirty) save(home, list)
    return list
  } catch {
    return []
  }
}

function save(home: string, list: Connection[]) {
  const f = connectionsPath(home)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  keepUnreadableJson(f)
  const tmp = `${f}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, connections: list }, null, 2) + '\n', { mode: 0o600 })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {}
  fs.renameSync(tmp, f)
}

function cleanWindowValue(w: unknown, label = 'contextWindow'): number | undefined {
  if (w === undefined || w === null) return undefined
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 2_048 || w > 10_000_000) {
    throw new ConnectionError(`${label} must be between 2048 and 10000000 tokens`)
  }
  return Math.round(w)
}

function cleanModels(models: unknown): ConnectionModel[] {
  if (!Array.isArray(models)) throw new ConnectionError('models must be a list of { id, enabled }')
  const seen = new Set<string>()
  const out: ConnectionModel[] = []
  for (const m of models) {
    const id = typeof m?.id === 'string' ? m.id.trim() : ''
    if (!isValidModelId(id)) throw new ConnectionError(`invalid model id "${String(m?.id).slice(0, 40)}"`)
    if (seen.has(id)) continue
    seen.add(id)
    const cw = cleanWindowValue(m?.contextWindow, `model "${id}" contextWindow`)
    out.push({ id, enabled: m.enabled !== false, ...(cw !== undefined ? { contextWindow: cw } : {}) })
  }
  return out
}

function validate(c: Connection, others: Connection[]) {
  if (!c.name.trim() || c.name.length > 60) throw new ConnectionError('name must be 1–60 characters')
  if (others.some((o) => o.name.toLowerCase() === c.name.toLowerCase())) throw new ConnectionError(`a connection named "${c.name}" already exists`, 409)
  if (!CONNECTION_PROTOCOLS.includes(c.protocol)) throw new ConnectionError(`protocol must be one of ${CONNECTION_PROTOCOLS.join(', ')}`)
  if (!normalizeBaseURL(c.baseURL)) throw new ConnectionError('base URL must be an http(s) URL without credentials')
  if (c.keyEnv !== undefined && !ENV_RE.test(c.keyEnv)) throw new ConnectionError('key variable must look like MY_API_KEY')
  if (c.deploy !== undefined && c.deploy !== 'self-hosted' && c.deploy !== 'cloud') throw new ConnectionError(`deploy must be one of ${DEPLOY_MODES.join(', ')}`)
  if (c.contextWindow !== undefined) cleanWindowValue(c.contextWindow)
  if (c.sessionAffinity !== undefined && typeof c.sessionAffinity !== 'boolean') throw new ConnectionError('sessionAffinity must be a boolean')
}

function applyDeploy(next: Connection, v: unknown) {
  if (v === undefined) return
  if (v === null || v === 'auto') delete next.deploy
  else next.deploy = v as Connection['deploy']
}

function applyContextWindow(next: Connection, v: unknown) {
  if (v === undefined) return
  if (v === null) delete next.contextWindow
  else next.contextWindow = cleanWindowValue(v)
}

function applyPrices(next: Connection, v: unknown) {
  if (v === undefined) return
  if (v === null) return void delete next.prices
  let prices: ConnPrices
  try {
    prices = cleanConnPrices(v)
  } catch (e) {
    throw new ConnectionError((e as Error).message)
  }
  if (Object.keys(prices).length) next.prices = prices
  else delete next.prices
}

function applySessionAffinity(next: Connection, v: unknown) {
  if (v === undefined) return
  if (v === null) delete next.sessionAffinity
  else if (typeof v === 'boolean') next.sessionAffinity = v
  else throw new ConnectionError('sessionAffinity must be a boolean')
}

export function addConnection(home: string, input: ConnectionInput, now = new Date()): Connection {
  const preset = presetById(input.preset ?? 'custom')
  if (!preset) throw new ConnectionError(`unknown preset "${input.preset}"`)
  const list = listConnections(home)
  const base = normalizeBaseURL(input.baseURL ?? preset.baseURL)
  let name = (input.name ?? preset.label).trim()
  if (!input.name) for (let i = 2; list.some((o) => o.name.toLowerCase() === name.toLowerCase()); i++) name = `${preset.label} ${i}`
  const t = now.toISOString()
  const c: Connection = {
    id: `c_${randomBytes(5).toString('hex')}`,
    name,
    preset: preset.id,
    protocol: input.protocol ?? preset.protocol,
    baseURL: base ?? (input.baseURL ?? '').trim(),
    ...((input.keyEnv ?? preset.keyEnv) ? { keyEnv: (input.keyEnv ?? preset.keyEnv)! } : {}),
    models: input.models ? (migrateModelList(cleanModels(input.models), preset.id, base ?? input.baseURL).models as ConnectionModel[]) : preset.models.map((id) => ({ id, enabled: true })),
    enabled: input.enabled !== false,
    createdAt: t,
    updatedAt: t,
  }
  applyDeploy(c, input.deploy)
  applyContextWindow(c, input.contextWindow)
  applyPrices(c, input.prices)
  applySessionAffinity(c, input.sessionAffinity)
  validate(c, list)
  save(home, [...list, c])
  return c
}

export function updateConnection(home: string, id: string, patch: ConnectionInput, now = new Date()): Connection {
  const list = listConnections(home)
  const i = list.findIndex((c) => c.id === id)
  if (i < 0) throw new ConnectionError(`no connection ${id}`, 404)
  const cur = list[i]!
  const next: Connection = { ...cur, updatedAt: now.toISOString() }
  if (patch.name !== undefined) next.name = String(patch.name).trim()
  if (patch.protocol !== undefined) next.protocol = patch.protocol
  if (patch.baseURL !== undefined) next.baseURL = normalizeBaseURL(String(patch.baseURL)) ?? String(patch.baseURL).trim()
  if (patch.keyEnv === null || patch.keyEnv === '') delete next.keyEnv
  else if (patch.keyEnv !== undefined) next.keyEnv = patch.keyEnv
  if (patch.models !== undefined) next.models = migrateModelList(cleanModels(patch.models), next.preset, next.baseURL).models as ConnectionModel[]
  if (patch.enabled !== undefined) next.enabled = !!patch.enabled
  applyDeploy(next, patch.deploy)
  applyContextWindow(next, patch.contextWindow)
  applyPrices(next, patch.prices)
  applySessionAffinity(next, patch.sessionAffinity)
  validate(next, list.filter((_, j) => j !== i))
  list[i] = next
  save(home, list)
  return next
}

/**
 * Create or replace a connection with a fixed id (its keychain entry and model picks survive the replace).
 * Validated like any other connection.
 */
export function putConnection(home: string, c: Connection): Connection {
  const list = listConnections(home)
  const i = list.findIndex((x) => x.id === c.id)
  const next: Connection = { ...c, models: cleanModels(c.models) }
  validate(next, list.filter((_, j) => j !== i))
  if (i >= 0) list[i] = next
  else list.push(next)
  save(home, list)
  return next
}

export function removeConnection(home: string, id: string): void {
  const list = listConnections(home)
  if (!list.some((c) => c.id === id)) throw new ConnectionError(`no connection ${id}`, 404)
  save(home, list.filter((c) => c.id !== id))
}

export type KeySource = 'stored' | 'env' | 'none' | 'missing'

/** Where this connection's key comes from (the key itself is returned only for server-side calls). */
export function connectionKey(c: Connection, keys: ConnectionKeys | undefined, env: NodeJS.ProcessEnv): { source: KeySource; key?: string } {
  const stored = keys?.get(c.id)
  if (stored) return { source: 'stored', key: stored }
  const fromEnv = c.keyEnv ? env[c.keyEnv] : undefined
  if (fromEnv) return { source: 'env', key: fromEnv }
  const preset = presetById(c.preset)
  // built-in vendors always need a key, even behind a local proxy URL
  if (preset?.local || (!preset?.builtin && isLocalURL(c.baseURL))) return { source: 'none' }
  return { source: 'missing' }
}

export interface ProbeResult {
  ok: boolean
  models: string[]
  latencyMs: number
  status?: number
  error?: string
  /** BL-273c: why it failed (or `empty`: it answered but listed no models), so a client can say it in its own language */
  kind?: ProbeKind
}
export type ProbeKind = 'auth' | 'not-found' | 'html' | 'not-json' | 'http' | 'timeout' | 'unreachable' | 'empty'

const looksLikeHtml = (ct: string | null, body: string) => /text\/html/i.test(ct ?? '') || /^\s*<(!doctype|html|head|body)/i.test(body)

async function collectAnthropicPages(
  fetchImpl: typeof globalThis.fetch,
  baseReqUrl: string,
  headers: Record<string, string>,
  firstPage: unknown,
  models: Set<string>,
  signal: AbortSignal,
): Promise<void> {
  const seenCursors = new Set<string>()
  let page: any = firstPage
  for (let i = 1; i < MAX_ANTHROPIC_MODEL_PAGES && page?.has_more === true && typeof page?.last_id === 'string'; i++) {
    const cursor = page.last_id.trim()
    if (!cursor || seenCursors.has(cursor)) break
    seenCursors.add(cursor)
    const nextUrl = `${baseReqUrl}${baseReqUrl.includes('?') ? '&' : '?'}after_id=${encodeURIComponent(cursor)}`
    let nextRes: Response
    try {
      nextRes = await fetchImpl(nextUrl, { headers, signal })
    } catch {
      break
    }
    if (!nextRes.ok) {
      await nextRes.body?.cancel().catch(() => {})
      break
    }
    const nextText = (await nextRes.text().catch(() => '')).slice(0, 2_000_000)
    if (looksLikeHtml(nextRes.headers.get('content-type'), nextText)) break
    try {
      page = JSON.parse(nextText)
    } catch {
      break
    }
    for (const id of parseModelList('anthropic', page)) models.add(id)
  }
}

/** Ask the endpoint for its models (also the connection test). Errors never include the key. */
export async function probeConnection(c: Pick<Connection, 'protocol' | 'baseURL'>, key: string | undefined, o: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {}): Promise<ProbeResult> {
  const t0 = Date.now()
  const fetchImpl = o.fetch ?? globalThis.fetch
  const req = modelsRequest(c.protocol, c.baseURL, key)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 10_000)
  try {
    let headers = req.headers
    let r = await fetchImpl(req.url, { headers, signal: ac.signal })
    // Some third-party Anthropic-protocol relays gate GET /v1/models behind Bearer auth even when /v1/messages accepts x-api-key;
    // retry once on the same URL with Bearer (never on official api.anthropic.com).
    if ((r.status === 401 || r.status === 403) && c.protocol === 'anthropic' && key && !isOfficialVendorURL('anthropic', c.baseURL)) {
      await r.body?.cancel().catch(() => {})
      const bearerHeaders = { 'anthropic-version': '2023-06-01', authorization: `Bearer ${key}` }
      const r2 = await fetchImpl(req.url, { headers: bearerHeaders, signal: ac.signal })
      if (r2.ok) {
        r = r2
        headers = bearerHeaders
      } else {
        await r2.body?.cancel().catch(() => {})
      }
    }
    const latencyMs = Date.now() - t0
    if (!r.ok) {
      await r.body?.cancel().catch(() => {})
      const kind: ProbeKind = r.status === 401 || r.status === 403 ? 'auth' : r.status === 404 ? 'not-found' : 'http'
      const hint = kind === 'auth' ? 'the key was rejected' : kind === 'not-found' ? 'no model list at this URL; check the base URL' : `HTTP ${r.status}`
      return { ok: false, models: [], latencyMs, status: r.status, error: hint, kind }
    }
    const text = (await r.text().catch(() => '')).slice(0, 2_000_000)
    if (looksLikeHtml(r.headers.get('content-type'), text)) {
      return { ok: false, models: [], latencyMs, status: r.status, kind: 'html', error: 'this address answered with a web page, not an API; the API is usually at the same address plus /v1' }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return { ok: false, models: [], latencyMs, status: r.status, kind: 'not-json', error: 'the answer was not a model list (not JSON); check the base URL and protocol' }
    }
    const found = new Set(parseModelList(c.protocol, json))
    if (c.protocol === 'anthropic') await collectAnthropicPages(fetchImpl, req.url, headers, json, found, ac.signal)
    const models = [...found].sort((x, y) => x.localeCompare(y))
    return { ok: true, models, latencyMs, status: r.status, ...(models.length ? {} : { kind: 'empty' as const }) }
  } catch (e: any) {
    const timedOut = e?.name === 'AbortError'
    const msg = timedOut ? 'timed out' : String(e?.cause?.code ?? e?.message ?? e)
    return { ok: false, models: [], latencyMs: Date.now() - t0, error: `could not reach ${new URL(req.url).host} (${msg})`, kind: timedOut ? 'timeout' : 'unreachable' }
  } finally {
    clearTimeout(timer)
  }
}

/** Merge a refreshed list: keep known models' toggles, add new ones enabled when the list was empty, else disabled. */
export function mergeModels(current: ConnectionModel[], fetched: string[], preset?: string, baseURL?: string): ConnectionModel[] {
  const migrated = (migrateModelList(current, preset, baseURL).models as ConnectionModel[]).filter((m) => isValidModelId(m.id))
  const byId = new Map(migrated.map((m) => [m.id, m]))
  const fresh = migrated.length === 0
  // drop wildcard / malformed ids from third-party relays, and retired vendor ids (or fold into their successor)
  const fetchedIds = [
    ...new Set(
      fetched
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => isValidModelId(id) && !isRetiredChatModel(preset, id, baseURL))
        .map((id) => rewriteModelId(id, preset, baseURL))
        .filter((id) => isValidModelId(id)),
    ),
  ]
  const out = fetchedIds.map((id) => byId.get(id) ?? { id, enabled: fresh })
  const listed = new Set(fetchedIds)
  // models the user added by hand that the endpoint doesn't list stay, after the listed ones;
  // drop a retired id whose replacement is already listed (so MiniMax-M2 does not linger after refresh)
  for (const m of migrated) {
    if (listed.has(m.id)) continue
    const repl = rewriteModelId(m.id, preset, baseURL)
    if (repl !== m.id && listed.has(repl)) continue
    out.push(m)
  }
  return out
}

/** Built-in provider key variables satisfied by stored keys (for `createModel`'s env). */
export function builtinKeyEnv(home: string, keys: ConnectionKeys | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!keys?.size) return out
  for (const c of listConnections(home)) {
    const p = presetById(c.preset)
    const k = keys.get(c.id)
    if (!c.enabled || !p?.builtin || !k || !p.keyEnv || out[p.keyEnv]) continue
    out[p.keyEnv] = k
  }
  return out
}

/** Save a refreshed model list (merged with the current toggles) and stamp `refreshedAt`. */
export function applyRefresh(home: string, id: string, fetched: string[], now = new Date()): { connection: Connection; added: string[] } {
  const cur = listConnections(home).find((c) => c.id === id)
  if (!cur) throw new ConnectionError(`no connection ${id}`, 404)
  const before = new Set(cur.models.map((m) => m.id))
  // drop wildcard/malformed ids from third-party relays, and image / video ids (offered in media/sources.ts)
  const cleanFetched = [
    ...new Set(
      fetched
        .map((m) => (typeof m === 'string' ? m.trim() : ''))
        .filter((m) => isValidModelId(m)),
    ),
  ]
  updateConnection(home, id, { models: mergeModels(cur.models, cleanFetched, cur.preset, cur.baseURL) }, now)
  const list = listConnections(home)
  const c = list.find((x) => x.id === id)!
  c.refreshedAt = now.toISOString()
  save(home, list)
  const validFetched = new Set(
    cleanFetched
      .filter((m) => !isRetiredChatModel(cur.preset, m, cur.baseURL))
      .map((m) => rewriteModelId(m, cur.preset, cur.baseURL)),
  )
  return { connection: c, added: c.models.map((m) => m.id).filter((m) => !before.has(m) && validFetched.has(m)) }
}

export const BUILTIN_BASE_URL_ENV: Record<'openai' | 'anthropic' | 'deepseek', string> = {
  deepseek: 'DEEPSEEK_BASE_URL',
  openai: 'OPENAI_BASE_URL',
  anthropic: 'ANTHROPIC_BASE_URL',
}

export const BUILTIN_PROTOCOL_ENV: Record<'openai' | 'anthropic' | 'deepseek', string> = {
  deepseek: 'DEEPSEEK_PROTOCOL',
  openai: 'OPENAI_PROTOCOL',
  anthropic: 'ANTHROPIC_PROTOCOL',
}

export const BUILTIN_AFFINITY_ENV: Record<'openai' | 'anthropic' | 'deepseek', string> = {
  deepseek: 'DEEPSEEK_SESSION_AFFINITY',
  openai: 'OPENAI_SESSION_AFFINITY',
  anthropic: 'ANTHROPIC_SESSION_AFFINITY',
}

/**
 * BL-050b: env additions for the built-in providers from their saved connections: stored keys
 * (as `builtinKeyEnv`), a key in the connection's own variable (`agent connections key DeepSeek --env MY_DS_KEY`,
 * which Settings already counts as connected) as the vendor variable, a changed base URL (proxy, regional
 * endpoint) as `*_BASE_URL`, plus a changed wire protocol as `*_PROTOCOL`. Values already in `env` win;
 * when multiple connections share a built-in preset, the first enabled one with a usable key wins as a unit.
 */
export function builtinConnectionEnv(home: string, keys: ConnectionKeys | undefined, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  const all = listConnections(home).filter((c) => c.enabled && presetById(c.preset)?.builtin)
  for (const builtin of ['deepseek', 'openai', 'anthropic'] as const) {
    const group = all.filter((c) => presetById(c.preset)?.builtin === builtin)
    if (!group.length) continue
    const c = group.find((x) => connectionKey(x, keys, env).source !== 'missing') ?? group[0]!
    const p = presetById(c.preset)!
    const k = connectionKey(c, keys, env)
    if (k.key && p.keyEnv && !env[p.keyEnv] && !out[p.keyEnv]) out[p.keyEnv] = k.key
    const url = normalizeBaseURL(c.baseURL)
    const urlEnv = BUILTIN_BASE_URL_ENV[builtin]
    if (url && url !== normalizeBaseURL(p.baseURL) && !env[urlEnv]) out[urlEnv] = url
    const protoEnv = BUILTIN_PROTOCOL_ENV[builtin]
    if (c.protocol && c.protocol !== p.protocol && !env[protoEnv]) out[protoEnv] = c.protocol
    const affEnv = BUILTIN_AFFINITY_ENV[builtin]
    if (c.sessionAffinity === false && !env[affEnv]) out[affEnv] = '0'
  }
  return out
}

/** BL-050b: resolver for `conn:<id>` models (enabled models only; key from memory or env). */
export function connectionResolver(home: string, keys: ConnectionKeys | undefined, env: NodeJS.ProcessEnv): (id: string) => ResolvedConnection | undefined {
  return (id) => {
    const c = listConnections(home).find((x) => x.id === id)
    if (!c) return undefined
    const k = connectionKey(c, keys, env)
    const modelWindows: Record<string, number> = {}
    for (const m of c.models) if (m.enabled && typeof m.contextWindow === 'number' && m.contextWindow > 0) modelWindows[m.id] = m.contextWindow
    return {
      id: c.id,
      name: c.name,
      preset: c.preset,
      protocol: c.protocol,
      baseURL: normalizeBaseURL(c.baseURL) ?? c.baseURL,
      enabled: c.enabled,
      models: c.models.filter((m) => m.enabled).map((m) => m.id),
      keySource: k.source,
      ...(k.key ? { key: k.key } : {}),
      ...(c.keyEnv ? { keyEnv: c.keyEnv } : {}),
      ...(c.deploy ? { deploy: c.deploy } : {}),
      ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
      ...(Object.keys(modelWindows).length ? { modelContextWindows: modelWindows } : {}),
      ...(c.sessionAffinity !== undefined ? { sessionAffinity: c.sessionAffinity } : {}),
    }
  }
}
