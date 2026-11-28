// Enterprise / intranet mode for the settings page: read the policy in effect, save the user's part, re-apply it live.
import path from 'node:path'
import { cleanPolicyFile, type EnterprisePolicy, type EnterpriseRuntime, loadEnterprisePolicy, odeHome, onEgressBlocked, parseAllowEntry, saveUserPolicy } from '@ode/core'
import type { Hono } from 'hono'
import type { EnterpriseBlockedView, EnterprisePutBody, EnterpriseResponse } from './protocol-enterprise'

export interface EnterpriseRouteDeps {
  home: string
  env: NodeJS.ProcessEnv
  /** the runtime in effect (undefined = the host did not apply a policy) */
  runtime: () => EnterpriseRuntime | undefined
  /** re-apply a saved policy in this process (egress guard, redaction, session defaults); absent = restart needed */
  apply?: (policy: EnterprisePolicy) => EnterpriseRuntime
  /** a new runtime is in effect: idle chats rebuild with it */
  changed: (r: EnterpriseRuntime) => void
}

const MAX_BLOCKED = 50
const MAX_LIST = 500

function viewOf(p: EnterprisePolicy): EnterpriseResponse['policy'] {
  return { enabled: p.enabled, egress: { ...p.egress, allow: [...p.egress.allow] }, redaction: { ...p.redaction, kinds: [...p.redaction.kinds], internalDomains: [...p.redaction.internalDomains], terms: [...p.redaction.terms] }, storage: { ...p.storage } }
}

function storageOf(r: EnterpriseRuntime | undefined): EnterpriseResponse['storage'] {
  const s = r?.storage
  if (!s || s.state === 'off') return { state: 'off' }
  if (s.state === 'unavailable') return { state: 'unavailable', reason: s.reason }
  return { state: 'on', source: s.source, ...(s.source === 'file-wrapped' ? { wrapped: true } : {}) }
}

/** what is wrong with a PUT body (400), or undefined */
export function enterpriseBodyProblem(b: unknown): string | undefined {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'body must be an object'
  const x = b as Record<string, any>
  if (x.enabled !== undefined && typeof x.enabled !== 'boolean') return 'enabled must be true or false'
  for (const sec of ['egress', 'redaction', 'storage']) if (x[sec] !== undefined && (typeof x[sec] !== 'object' || x[sec] === null || Array.isArray(x[sec]))) return `${sec} must be an object`
  const e = x.egress ?? {}
  if (e.mode !== undefined && e.mode !== 'open' && e.mode !== 'allowlist') return 'egress.mode must be open or allowlist'
  for (const k of ['allowPrivateNetworks', 'allowModelHosts']) if (e[k] !== undefined && typeof e[k] !== 'boolean') return `egress.${k} must be true or false`
  if (e.allow !== undefined) {
    if (!Array.isArray(e.allow) || e.allow.length > MAX_LIST || e.allow.some((s: unknown) => typeof s !== 'string' || s.length > 300)) return 'egress.allow must be a list of host names, *.domains, IPs, CIDRs or URLs'
    const bad = (e.allow as string[]).find((s) => s.trim() && !parseAllowEntry(s))
    if (bad !== undefined) return `egress.allow: cannot read “${bad.slice(0, 80)}”`
  }
  const r = x.redaction ?? {}
  for (const k of ['enabled', 'skipForLocalModels']) if (r[k] !== undefined && typeof r[k] !== 'boolean') return `redaction.${k} must be true or false`
  for (const k of ['kinds', 'internalDomains', 'terms']) if (r[k] !== undefined && (!Array.isArray(r[k]) || r[k].length > MAX_LIST || r[k].some((s: unknown) => typeof s !== 'string' || s.length > 300))) return `redaction.${k} must be a list of strings`
  const s = x.storage ?? {}
  if (s.encrypt !== undefined && typeof s.encrypt !== 'boolean') return 'storage.encrypt must be true or false'
  return undefined
}

export function enterpriseRoutes(app: Hono, d: EnterpriseRouteDeps): { close(): void } {
  const blocked: EnterpriseBlockedView[] = []
  const off = onEgressBlocked((e) => {
    blocked.unshift({ host: e.host, ...(e.port ? { port: e.port } : {}), at: new Date().toISOString() })
    blocked.length = Math.min(blocked.length, MAX_BLOCKED)
  })
  const load = () => loadEnterprisePolicy({ env: d.env, home: d.home })
  const response = (p: EnterprisePolicy, extra: Partial<EnterpriseResponse> = {}): EnterpriseResponse => {
    const r = d.runtime()
    const stats = r?.redactor?.stats()
    return {
      policy: viewOf(p),
      locked: [...p.locked],
      sources: [...p.sources],
      userFile: path.join(odeHome(d.env, d.home), 'enterprise.json'),
      applied: !!r,
      storage: storageOf(r),
      ...(stats ? { redacted: Object.fromEntries(Object.entries(stats).filter(([, n]) => n > 0)) } : {}),
      blocked: [...blocked],
      ...extra,
    }
  }

  app.get('/api/enterprise', (c) => {
    try {
      return c.json(response(load()))
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e), code: 'bad_policy' }, 500)
    }
  })

  app.put('/api/enterprise', async (c) => {
    const b = (await c.req.json().catch(() => undefined)) as EnterprisePutBody | undefined
    const bad = enterpriseBodyProblem(b)
    if (bad) return c.json({ error: bad }, 400)
    let cur: EnterprisePolicy
    try {
      cur = load()
    } catch (e: any) {
      return c.json({ error: e?.message ?? String(e), code: 'bad_policy' }, 500)
    }
    const want = cleanPolicyFile(b)
    const locked = new Set(cur.locked)
    const tried = Object.keys(want).filter((k) => locked.has(k))
    if (tried.length) return c.json({ error: `set by your administrator: ${tried.join(', ')}`, code: 'locked', locked: tried }, 403)
    const next: EnterprisePolicy = { ...cur, egress: { ...cur.egress }, redaction: { ...cur.redaction }, storage: { ...cur.storage } }
    for (const [k, v] of Object.entries(want)) {
      if (k === 'enabled') next.enabled = v as boolean
      else {
        const [sec, f] = k.split('.') as ['egress' | 'redaction' | 'storage', string]
        ;(next[sec] as unknown as Record<string, unknown>)[f] = v
      }
    }
    // turning enterprise mode on picks the enterprise defaults for anything the body leaves out
    if (want.enabled === true && !cur.enabled) {
      if (!('egress.mode' in want) && !locked.has('egress.mode')) next.egress.mode = 'allowlist'
      if (!('redaction.enabled' in want) && !locked.has('redaction.enabled')) next.redaction.enabled = true
    }
    saveUserPolicy(next, { env: d.env, home: d.home, locked: cur.locked })
    const saved = load()
    const before = d.runtime()
    const restartNeeded = (before?.policy.storage.encrypt ?? false) !== saved.storage.encrypt || !d.apply
    // at-rest encryption is not switched in a running process (open stores keep their key): it applies on restart
    if (d.apply) d.changed(d.apply(before ? { ...saved, storage: before.policy.storage } : saved))
    return c.json(response(saved, restartNeeded ? { restartNeeded: true } : {}))
  })

  return { close: off }
}
