/**
 * Enterprise policy: intranet egress allowlist, outbound redaction (脱敏) and at-rest encryption switches.
 *
 * Read from (later wins):
 *   1. built-in defaults (everything off: a personal install behaves like any local tool)
 *   2. the user's file `~/.ode/enterprise.json` (or `$ODE_HOME/enterprise.json`)
 *   3. the machine-wide managed file (`$ODE_MANAGED_POLICY`, else `/etc/ode-agent/policy.json`,
 *      `/Library/Application Support/OdeAgent/policy.json`, `%ProgramData%\OdeAgent\policy.json`).
 *      Fields set there are locked: the user file cannot change them.
 * A project folder can never change this policy (a cloned repository must not open the network).
 * `ODE_ENTERPRISE=1` turns enterprise mode on without a file.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type EgressMode = 'open' | 'allowlist'
export const REDACTION_KINDS = ['secret', 'email', 'phone', 'ip', 'host', 'term'] as const
export type RedactionKind = (typeof REDACTION_KINDS)[number]

export interface EgressPolicy {
  /** 'open' = no restriction (default outside enterprise mode); 'allowlist' = only the hosts below */
  mode: EgressMode
  /** host patterns: `llm.corp.example`, `*.corp.example`, `10.0.0.0/8`, `fd00::/8`, `host:port`, `[::1]:8080` */
  allow: string[]
  /** RFC 1918 / ULA / link-local addresses count as intranet and are allowed (default true). Loopback is always allowed. */
  allowPrivateNetworks: boolean
  /** hosts of the configured model endpoints are allowed automatically (default true; a managed policy can set false) */
  allowModelHosts: boolean
}

export interface RedactionPolicy {
  /** replace sensitive values with placeholders before a request leaves (default: on in enterprise mode) */
  enabled: boolean
  kinds: RedactionKind[]
  /** domains treated as internal: the domain itself and every subdomain are replaced (`corp.example`) */
  internalDomains: string[]
  /** custom dictionary: customer names, project code names… (exact, case-insensitive for Latin letters) */
  terms: string[]
  /** skip redaction when the model endpoint itself is loopback / intranet (default false: always redact) */
  skipForLocalModels: boolean
}

export interface StoragePolicy {
  /** encrypt chat content, memory and audit lines on disk when a key is available (default true) */
  encrypt: boolean
}

export interface RefinePolicy {
  /** the hint after a compaction that /refine exists may be switched on by the user (default true; lock false to forbid) */
  autoSuggest: boolean
}

export interface ProxyPolicy {
  /** the local masking model proxy (`ode proxy`) may be used (default true; lock false to forbid) */
  allowed: boolean
}

export interface SelfImprovePolicy {
  /** the feature may be used (default true; a managed policy locks false to forbid it) */
  allowed: boolean
  /** a hard ceiling (USD) for one run's budget that the user cannot raise; unset = no ceiling */
  maxUsd?: number
}

export interface EnterprisePolicy {
  enabled: boolean
  egress: EgressPolicy
  redaction: RedactionPolicy
  storage: StoragePolicy
  refine: RefinePolicy
  proxy: ProxyPolicy
  /** `ode optimize` (GEPA-style offline prompt / skill optimization) */
  optimize: SelfImprovePolicy
  /** harness evolution (experimental) */
  evolve: SelfImprovePolicy
  /** files that contributed (for `ode policy` / the settings page); no values */
  sources: string[]
  /** dotted field names fixed by the managed policy */
  locked: string[]
}

export function odeHome(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.ODE_HOME?.trim() || path.join(home, '.ode')
}

export function managedPolicyPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.ODE_MANAGED_POLICY?.trim()) return env.ODE_MANAGED_POLICY.trim()
  if (platform === 'win32') return path.join(env.ProgramData || 'C:\\ProgramData', 'OdeAgent', 'policy.json')
  if (platform === 'darwin') return '/Library/Application Support/OdeAgent/policy.json'
  return '/etc/ode-agent/policy.json'
}

export function defaultPolicy(enabled = false): EnterprisePolicy {
  return {
    enabled,
    egress: { mode: enabled ? 'allowlist' : 'open', allow: [], allowPrivateNetworks: true, allowModelHosts: true },
    redaction: { enabled, kinds: [...REDACTION_KINDS], internalDomains: [], terms: [], skipForLocalModels: false },
    storage: { encrypt: true },
    refine: { autoSuggest: true },
    proxy: { allowed: true },
    optimize: { allowed: true },
    evolve: { allowed: true },
    sources: [],
    locked: [],
  }
}

const strList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : undefined

type Raw = Record<string, any>

/** Fields present in one raw file, flattened (`egress.mode`), with cleaned values. Unknown or invalid values are ignored. */
export function cleanPolicyFile(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const r = raw as Raw
  if (typeof r.enabled === 'boolean') out.enabled = r.enabled
  const e = r.egress
  if (e && typeof e === 'object') {
    if (e.mode === 'open' || e.mode === 'allowlist') out['egress.mode'] = e.mode
    const allow = strList(e.allow)
    if (allow) out['egress.allow'] = allow
    if (typeof e.allowPrivateNetworks === 'boolean') out['egress.allowPrivateNetworks'] = e.allowPrivateNetworks
    if (typeof e.allowModelHosts === 'boolean') out['egress.allowModelHosts'] = e.allowModelHosts
  }
  const m = r.redaction
  if (m && typeof m === 'object') {
    if (typeof m.enabled === 'boolean') out['redaction.enabled'] = m.enabled
    const kinds = strList(m.kinds)?.filter((k): k is RedactionKind => (REDACTION_KINDS as readonly string[]).includes(k))
    if (kinds) out['redaction.kinds'] = kinds
    const d = strList(m.internalDomains)?.map((x) => x.toLowerCase().replace(/^\*?\./, ''))
    if (d) out['redaction.internalDomains'] = d
    const t = strList(m.terms)
    if (t) out['redaction.terms'] = t
    if (typeof m.skipForLocalModels === 'boolean') out['redaction.skipForLocalModels'] = m.skipForLocalModels
  }
  const s = r.storage
  if (s && typeof s === 'object' && typeof s.encrypt === 'boolean') out['storage.encrypt'] = s.encrypt
  if (r.refine && typeof r.refine === 'object' && typeof r.refine.autoSuggest === 'boolean') out['refine.autoSuggest'] = r.refine.autoSuggest
  if (r.proxy && typeof r.proxy === 'object' && typeof r.proxy.allowed === 'boolean') out['proxy.allowed'] = r.proxy.allowed
  for (const sec of ['optimize', 'evolve'] as const) {
    const x = r[sec]
    if (!x || typeof x !== 'object') continue
    if (typeof x.allowed === 'boolean') out[`${sec}.allowed`] = x.allowed
    if (typeof x.maxUsd === 'number' && Number.isFinite(x.maxUsd) && x.maxUsd >= 0) out[`${sec}.maxUsd`] = x.maxUsd
  }
  return out
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch (e: any) {
    if (e?.code === 'ENOENT') return undefined
    throw new Error(`Invalid enterprise policy file ${file}: ${e?.message ?? e}`)
  }
}

/** Optional dictionary file next to the policy: one term per line, `#` comments. */
function readTermsFile(file: string): string[] {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*$/, '').trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export interface LoadPolicyOptions {
  env?: NodeJS.ProcessEnv
  home?: string
  platform?: NodeJS.Platform
}

export function loadEnterprisePolicy(o: LoadPolicyOptions = {}): EnterprisePolicy {
  const env = o.env ?? process.env
  const userFile = path.join(odeHome(env, o.home), 'enterprise.json')
  const managedFile = managedPolicyPath(env, o.platform)
  const userRaw = readJson(userFile)
  const managedRaw = readJson(managedFile)
  const user = cleanPolicyFile(userRaw)
  const managed = cleanPolicyFile(managedRaw)
  const envOn = env.ODE_ENTERPRISE === '1' || env.ODE_ENTERPRISE === 'true'
  const enabled = (managed.enabled as boolean | undefined) ?? (envOn ? true : undefined) ?? (user.enabled as boolean | undefined) ?? false
  const p = defaultPolicy(enabled)
  const apply = (fields: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'enabled') continue
      const [a, b] = k.split('.') as [keyof EnterprisePolicy, string]
      ;(p[a] as Raw)[b] = v
    }
  }
  apply(user)
  apply(managed)
  p.locked = Object.keys(managed)
  if (userRaw !== undefined) p.sources.push(userFile)
  if (managedRaw !== undefined) p.sources.push(managedFile)
  const termsFile = path.join(path.dirname(managedRaw !== undefined ? managedFile : userFile), 'redaction-terms.txt')
  const extraTerms = readTermsFile(termsFile)
  if (extraTerms.length) p.redaction.terms = [...new Set([...p.redaction.terms, ...extraTerms])]
  return p
}

/** Save the user-editable part of the policy (fields the managed file locks are dropped). */
export function saveUserPolicy(policy: Pick<EnterprisePolicy, 'enabled' | 'egress' | 'redaction' | 'storage'> & Partial<Pick<EnterprisePolicy, 'refine' | 'proxy'>>, o: LoadPolicyOptions & { locked?: string[] } = {}): string {
  const file = path.join(odeHome(o.env ?? process.env, o.home), 'enterprise.json')
  const locked = new Set(o.locked ?? [])
  const body: Raw = { enabled: policy.enabled, egress: {}, redaction: {}, storage: {}, ...(policy.refine ? { refine: {} } : {}), ...(policy.proxy ? { proxy: {} } : {}) }
  for (const [sec, obj] of Object.entries({ egress: policy.egress, redaction: policy.redaction, storage: policy.storage, ...(policy.refine ? { refine: policy.refine } : {}), ...(policy.proxy ? { proxy: policy.proxy } : {}) }))
    for (const [k, v] of Object.entries(obj)) if (!locked.has(`${sec}.${k}`)) body[sec][k] = v
  if (locked.has('enabled')) delete body.enabled
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
  return file
}
