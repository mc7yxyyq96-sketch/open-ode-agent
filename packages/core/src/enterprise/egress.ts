/**
 * Outbound address allowlist for enterprise intranet mode.
 *
 * Enforced inside this process at three layers:
 *  - the built-in HTTP and HTTPS agents check the requested origin before a
 *    proxy or a pooled socket can replace the destination seen by connect();
 *  - `fetch` (globalThis.fetch and every fetch the core hands to a provider): the target URL is checked before the
 *    request starts, redirects are followed by hand so each hop is checked too;
 *  - raw sockets: `net.Socket.prototype.connect` (used by http/https, TLS, undici, WebSocket clients) refuses hosts
 *    that are not allowed. Host names outside the list are resolved first and allowed only when every address is
 *    loopback or (if enabled) a private network address.
 * Not covered here: child processes (Bash, stdio MCP servers, git). Those are covered by the OS sandbox with network
 * off and the outbound-command approval gate; the desktop also blocks Chromium requests with `session.webRequest`.
 */
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import type { EgressPolicy } from './config'

export class EgressBlockedError extends Error {
  readonly code = 'ODE_EGRESS_BLOCKED'
  constructor(
    readonly host: string,
    readonly port?: number,
    detail?: string,
  ) {
    super(`Outbound connection to ${host}${port ? `:${port}` : ''} blocked by the enterprise allowlist${detail ? ` (${detail})` : ''}. Add it to egress.allow in enterprise.json to allow it.`)
    this.name = 'EgressBlockedError'
  }
}

// ---------- addresses ----------

function v4ToInt(ip: string): number | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return undefined
  const parts = m.slice(1).map(Number)
  if (parts.some((p) => p > 255)) return undefined
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!
}

/** IPv6 text → 8 groups (handles `::` and a trailing embedded IPv4). */
function v6Groups(ip: string): number[] | undefined {
  let s = ip.toLowerCase().replace(/%.*$/, '')
  if (!s.includes(':')) return undefined
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s)
  if (v4) {
    const n = v4ToInt(v4[1]!)
    if (n === undefined) return undefined
    s = `${s.slice(0, v4.index)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return undefined
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? Number.parseInt(g, 16) : Number.NaN))
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : undefined
}

const v4In = (ip: number, base: number, bits: number) => (bits === 0 ? true : ip >>> (32 - bits) === base >>> (32 - bits))

function v6In(g: number[], base: number[], bits: number): boolean {
  for (let i = 0; i < 8 && bits > 0; i++, bits -= 16) {
    const take = Math.min(16, bits)
    const mask = (0xffff << (16 - take)) & 0xffff
    if ((g[i]! & mask) !== (base[i]! & mask)) return false
  }
  return true
}

/** IPv4-mapped IPv6 (`::ffff:10.0.0.1`) → the IPv4 number. */
function mappedV4(g: number[]): number | undefined {
  return g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff ? ((g[6]! << 16) >>> 0) + g[7]! : undefined
}

const PRIVATE_V4: [string, number][] = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10], // carrier-grade NAT, common for VPN / intranet overlays
  ['169.254.0.0', 16], // link-local
]

export function isLoopbackAddress(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  const n = v4ToInt(h)
  if (n !== undefined) return v4In(n, v4ToInt('127.0.0.0')!, 8)
  const g = v6Groups(h)
  if (!g) return false
  const m = mappedV4(g)
  if (m !== undefined) return v4In(m, v4ToInt('127.0.0.0')!, 8)
  return g.slice(0, 7).every((x) => x === 0) && g[7] === 1
}

export function isPrivateAddress(host: string): boolean {
  const n = v4ToInt(host)
  if (n !== undefined) return PRIVATE_V4.some(([b, bits]) => v4In(n, v4ToInt(b)!, bits))
  const g = v6Groups(host)
  if (!g) return false
  const m = mappedV4(g)
  if (m !== undefined) return PRIVATE_V4.some(([b, bits]) => v4In(m, v4ToInt(b)!, bits))
  return (g[0]! & 0xfe00) === 0xfc00 || (g[0]! & 0xffc0) === 0xfe80 // fc00::/7 unique local, fe80::/10 link-local
}

export const isIpLiteral = (host: string) => v4ToInt(host) !== undefined || v6Groups(host) !== undefined

// ---------- allowlist entries ----------

type Rule =
  | { kind: 'exact'; host: string; port?: number }
  | { kind: 'suffix'; suffix: string; port?: number }
  | { kind: 'cidr4'; base: number; bits: number; port?: number }
  | { kind: 'cidr6'; base: number[]; bits: number; port?: number }
  | { kind: 'any' }

/** Parse one allowlist entry. Accepts a bare host, `*.domain`, `.domain`, a CIDR, `host:port`, `[v6]:port` or a URL. */
export function parseAllowEntry(entry: string): Rule | undefined {
  let s = entry.trim().toLowerCase()
  if (!s) return undefined
  if (s === '*') return { kind: 'any' }
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      const u = new URL(s)
      s = u.port ? `${u.hostname}:${u.port}` : u.hostname
    } catch {
      return undefined
    }
  }
  let port: number | undefined
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(s)
  if (br) {
    s = br[1]!
    if (br[2]) port = Number(br[2])
  } else if (/^[^:]+:\d+$/.test(s)) {
    const i = s.lastIndexOf(':')
    port = Number(s.slice(i + 1))
    s = s.slice(0, i)
  }
  const cidr = /^(.+)\/(\d{1,3})$/.exec(s)
  if (cidr) {
    const bits = Number(cidr[2])
    const n4 = v4ToInt(cidr[1]!)
    if (n4 !== undefined && bits <= 32) return { kind: 'cidr4', base: n4, bits, port }
    const g = v6Groups(cidr[1]!)
    if (g && bits <= 128) return { kind: 'cidr6', base: g, bits, port }
    return undefined
  }
  s = s.replace(/\.$/, '')
  if (s.startsWith('*.')) return { kind: 'suffix', suffix: s.slice(2), port }
  if (s.startsWith('.')) return { kind: 'suffix', suffix: s.slice(1), port }
  if (!/^[a-z0-9_.:-]+$/.test(s)) return undefined
  return { kind: 'exact', host: s, port }
}

function ruleMatches(r: Rule, host: string, port: number | undefined): boolean {
  if (r.kind === 'any') return true
  if (r.port !== undefined && port !== undefined && r.port !== port) return false
  if (r.kind === 'exact') return host === r.host || (isIpLiteral(host) && isIpLiteral(r.host) && sameIp(host, r.host))
  if (r.kind === 'suffix') return host === r.suffix || host.endsWith(`.${r.suffix}`)
  if (r.kind === 'cidr4') {
    const n = v4ToInt(host) ?? (() => {
      const g = v6Groups(host)
      return g ? mappedV4(g) : undefined
    })()
    return n !== undefined && v4In(n, r.base, r.bits)
  }
  const g = v6Groups(host)
  return !!g && v6In(g, r.base, r.bits)
}

function sameIp(a: string, b: string): boolean {
  const na = v4ToInt(a)
  const nb = v4ToInt(b)
  if (na !== undefined || nb !== undefined) return na === nb
  const ga = v6Groups(a)
  const gb = v6Groups(b)
  return !!ga && !!gb && ga.every((x, i) => x === gb[i])
}

export const normalizeHost = (host: string) => host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/\.$/, '')

export interface EgressDecision {
  allowed: boolean
  /** why: 'open' | 'loopback' | 'private' | 'allowlist' | 'model' | 'blocked' | 'resolve' (name must be resolved first) */
  reason: 'open' | 'loopback' | 'private' | 'allowlist' | 'model' | 'blocked' | 'resolve'
}

export class EgressPolicyMatcher {
  private rules: Rule[]
  private modelRules: Rule[]
  constructor(
    readonly policy: EgressPolicy,
    modelHosts: string[] = [],
  ) {
    this.rules = policy.allow.map(parseAllowEntry).filter((r): r is Rule => !!r)
    this.modelRules = policy.allowModelHosts ? modelHosts.map(parseAllowEntry).filter((r): r is Rule => !!r) : []
  }

  /** Decision for a host before name resolution. `resolve` = a name that is only allowed if it resolves to a private address. */
  check(rawHost: string, port?: number): EgressDecision {
    if (this.policy.mode === 'open') return { allowed: true, reason: 'open' }
    const host = normalizeHost(rawHost)
    if (!host) return { allowed: false, reason: 'blocked' }
    if (isLoopbackAddress(host)) return { allowed: true, reason: 'loopback' }
    if (this.rules.some((r) => ruleMatches(r, host, port))) return { allowed: true, reason: 'allowlist' }
    if (this.modelRules.some((r) => ruleMatches(r, host, port))) return { allowed: true, reason: 'model' }
    if (isIpLiteral(host)) return this.policy.allowPrivateNetworks && isPrivateAddress(host) ? { allowed: true, reason: 'private' } : { allowed: false, reason: 'blocked' }
    return this.policy.allowPrivateNetworks ? { allowed: false, reason: 'resolve' } : { allowed: false, reason: 'blocked' }
  }

  /** Whether a resolved address is acceptable for a name that only passes through `resolve`. */
  resolvedAllowed(address: string, port?: number): boolean {
    const d = this.check(address, port)
    return d.allowed
  }

  /** Check a URL (http, https, ws, wss). Non-network schemes (data:, blob:, file:) are always allowed. */
  checkUrl(url: string | URL): EgressDecision & { host?: string; port?: number } {
    let u: URL
    try {
      u = typeof url === 'string' ? new URL(url) : url
    } catch {
      return { allowed: this.policy.mode === 'open', reason: this.policy.mode === 'open' ? 'open' : 'blocked' }
    }
    if (!/^(https?|wss?|ftp):$/.test(u.protocol)) return { allowed: true, reason: 'open' }
    const port = u.port ? Number(u.port) : u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : u.protocol === 'ftp:' ? 21 : 80
    return { ...this.check(u.hostname, port), host: normalizeHost(u.hostname), port }
  }
}

/** Host names (with port when set) of model endpoints, for `allowModelHosts`. */
export function hostsOfUrls(urls: (string | undefined)[]): string[] {
  const out = new Set<string>()
  for (const raw of urls) {
    if (!raw) continue
    try {
      const u = new URL(raw)
      out.add(u.port ? `${u.hostname}:${u.port}` : u.hostname)
    } catch {}
  }
  return [...out]
}

// ---------- name resolution ----------

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
type LookupFn = (hostname: string, options: dns.LookupOptions, cb: LookupCb) => void

/** A `lookup` for net.connect that only hands back addresses the matcher accepts. */
export function guardedLookup(m: EgressPolicyMatcher, host: string, port: number | undefined, inner?: LookupFn): LookupFn {
  const base: LookupFn = inner ?? (dns.lookup as unknown as LookupFn)
  return (hostname, options, cb) => {
    base(hostname, options, (err, address, family) => {
      if (err) return cb(err, address, family)
      const list = Array.isArray(address) ? address : [{ address, family: family ?? 4 }]
      const bad = list.find((a) => !m.resolvedAllowed(a.address, port))
      if (bad || !list.length) return cb(Object.assign(new EgressBlockedError(host, port, 'resolves to a public address'), { errno: 0 }) as any, address, family)
      cb(null, address, family)
    })
  }
}

/** Resolve `host` and decide (for the fetch layer, where we can't inject a lookup). */
export async function checkHostResolved(m: EgressPolicyMatcher, host: string, port?: number, lookup: typeof dns.promises.lookup = dns.promises.lookup): Promise<boolean> {
  const d = m.check(host, port)
  if (d.allowed) return true
  if (d.reason !== 'resolve') return false
  try {
    const list = await lookup(host, { all: true })
    return list.length > 0 && list.every((a) => m.resolvedAllowed(a.address, port))
  } catch {
    return false // the request would fail anyway; report it as blocked rather than leak a lookup error
  }
}

/**
 * Child processes (git) are outside the in-process guard, so a git remote the app itself fetches (plugin installs) is
 * checked here first. Accepts URLs and scp-style `user@host:path`; local paths pass.
 */
export async function assertRemoteAllowed(remote: string, m: EgressPolicyMatcher | undefined = current): Promise<void> {
  if (!m || m.policy.mode === 'open') return
  let host: string | undefined
  let port: number | undefined
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) {
    if (/^file:/i.test(remote)) return
    try {
      const u = new URL(remote)
      host = u.hostname
      port = u.port ? Number(u.port) : u.protocol === 'ssh:' ? 22 : u.protocol === 'git:' ? 9418 : u.protocol === 'http:' ? 80 : 443
    } catch {
      throw new EgressBlockedError(remote)
    }
  } else {
    const scp = /^(?:[^@/\s]+@)?(\[[^\]]+\]|[^:/\s]+):(?!\/\/)/.exec(remote)
    if (!scp || /^[a-z]$/i.test(scp[1]!)) return // a local path (or a Windows drive letter)
    host = scp[1]
    port = 22
  }
  const h = normalizeHost(host!)
  if (!(await checkHostResolved(m, h, port))) throw new EgressBlockedError(h, port)
}

// ---------- fetch guard ----------

const MAX_REDIRECTS = 20

/** Wrap a fetch so every target (and every redirect hop) is checked first. */
export function guardFetch(inner: typeof globalThis.fetch, getMatcher: () => EgressPolicyMatcher | undefined): typeof globalThis.fetch {
  const guarded = async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    const m = getMatcher()
    if (!m || m.policy.mode === 'open') return inner(input, init)
    let url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const assertOk = async (u: string) => {
      const d = m.checkUrl(u)
      if (d.allowed) return
      if (d.reason === 'resolve' && d.host && (await checkHostResolved(m, d.host, d.port))) return
      throw new EgressBlockedError(d.host ?? u, d.port)
    }
    await assertOk(url)
    const wantRedirect = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow')
    if (wantRedirect !== 'follow') return inner(input, init)
    let req: Parameters<typeof globalThis.fetch>[0] = input
    let reqInit: RequestInit = { ...(init ?? {}), redirect: 'manual' }
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const res = await inner(req, reqInit)
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (!loc) return res
      const next = new URL(loc, url).href
      await assertOk(next)
      // 303 (and 301/302 after POST) switch to GET without a body, like the platform fetch does
      const method = (reqInit.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')
      const headers = new Headers(reqInit.headers ?? (input instanceof Request ? input.headers : undefined))
      if (new URL(next).origin !== new URL(url).origin) (headers.delete('authorization'), headers.delete('cookie'))
      reqInit = { ...reqInit, headers, method: toGet ? 'GET' : method, ...(toGet ? { body: undefined } : {}) }
      url = next
      req = next
      try {
        await res.body?.cancel()
      } catch {}
    }
    throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`)
  }
  return guarded as typeof globalThis.fetch
}

// ---------- process-wide guard ----------

let current: EgressPolicyMatcher | undefined
let originalFetch: typeof globalThis.fetch | undefined
let originalConnect: typeof net.Socket.prototype.connect | undefined
const blockedListeners = new Set<(e: EgressBlockedError) => void>()

/** Told about every blocked connection (the desktop shows them; the CLI prints one line). */
export function onEgressBlocked(f: (e: EgressBlockedError) => void): () => void {
  blockedListeners.add(f)
  return () => void blockedListeners.delete(f)
}
const reportBlocked = (e: EgressBlockedError) => blockedListeners.forEach((f) => f(e))

export const currentEgressMatcher = () => current

// Node's environment proxy can replace the origin with a loopback socket.
// Inspect the request before dispatch on both built-in agents. addRequest
// and the error argument of onSocket are internal to Node, so keep their
// narrow types and lifecycle local to this adapter.
type Dispatch = (req: http.ClientRequest, opts: http.RequestOptions, ...rest: unknown[]) => void
type AgentDispatch = { addRequest: Dispatch; options?: { proxyEnv?: Record<string, string | undefined> } }
const originalDispatch = new Map<AgentDispatch, Dispatch>()

function installOriginGuard() {
  for (const [proto, defaultPort] of [[http.Agent.prototype, 80], [https.Agent.prototype, 443]] as const) {
    const agent = proto as unknown as AgentDispatch
    if (originalDispatch.has(agent) || typeof agent.addRequest !== 'function') continue
    const original = agent.addRequest
    originalDispatch.set(agent, original)
    agent.addRequest = function (req, opts, ...rest) {
      const m = current
      if (m && m.policy.mode !== 'open' && opts && !opts.socketPath) {
        const host = String(opts.hostname || opts.host || req.host || 'localhost')
        const port = Number(opts.port || defaultPort)
        const absolute = /^https?:\/\//i.test(req.path)
        const decision = absolute ? m.checkUrl(req.path) : { ...m.check(host, port), host, port }
        const env = this.options?.proxyEnv
        const viaProxy = absolute || (defaultPort === 443 && (env?.https_proxy || env?.HTTPS_PROXY))
        // A remote proxy resolves names itself. A local address lookup cannot
        // certify its destination, so proxied DNS needs an explicit host rule.
        if (!decision.allowed && (decision.reason !== 'resolve' || viaProxy)) {
          const err = new EgressBlockedError(normalizeHost(decision.host ?? host), decision.port ?? port)
          reportBlocked(err)
          const pending = req as unknown as { onSocket(socket: null, error: Error): void }
          pending.onSocket(null, err)
          return
        }
      }
      return original.call(this, req, opts, ...rest)
    }
  }
}

/** Install (or update) the process-wide guard. Returns an uninstall function (tests). */
export function installEgressGuard(policy: EgressPolicy, modelHosts: string[] = []): () => void {
  current = new EgressPolicyMatcher(policy, modelHosts)
  installOriginGuard()
  if (!originalConnect) {
    originalConnect = net.Socket.prototype.connect
    const orig = originalConnect
    net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: any[]) {
      const m = current
      if (!m || m.policy.mode === 'open') return (orig as any).apply(this, args)
      // net.connect() passes a normalized [options, cb] array; sockets can also be given (options), (port, host) or (path)
      const normalized = Array.isArray(args[0])
      const first = normalized ? args[0][0] : args[0]
      let opts: any
      if (first && typeof first === 'object') opts = first
      else if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) opts = { port: Number(first), host: typeof args[1] === 'string' ? args[1] : undefined }
      else return (orig as any).apply(this, args) // IPC path / named pipe: local
      if (opts.path) return (orig as any).apply(this, args)
      const host = String(opts.host ?? 'localhost')
      const port = opts.port !== undefined ? Number(opts.port) : undefined
      const d = m.check(host, port)
      if (d.allowed) return (orig as any).apply(this, args)
      if (d.reason === 'resolve' && !isIpLiteral(normalizeHost(host))) {
        const withLookup = { ...opts, lookup: guardedLookup(m, host, port, opts.lookup) }
        if (normalized) {
          args[0][0] = withLookup
          return (orig as any).apply(this, args)
        }
        if (first && typeof first === 'object') return (orig as any).apply(this, [withLookup, ...args.slice(1)])
        return (orig as any).apply(this, [withLookup, ...args.slice(2).filter((a) => typeof a === 'function')])
      }
      const err = new EgressBlockedError(normalizeHost(host), port)
      reportBlocked(err)
      process.nextTick(() => this.destroy(err))
      return this
    } as typeof net.Socket.prototype.connect
  }
  if (!originalFetch && typeof globalThis.fetch === 'function') {
    originalFetch = globalThis.fetch
    const guarded = guardFetch(originalFetch, () => current)
    globalThis.fetch = (async (...a: Parameters<typeof globalThis.fetch>) => {
      try {
        return await guarded(...a)
      } catch (e) {
        if (e instanceof EgressBlockedError) reportBlocked(e)
        throw e
      }
    }) as typeof globalThis.fetch
  }
  return uninstallEgressGuard
}

export function uninstallEgressGuard(): void {
  for (const [proto, original] of originalDispatch) proto.addRequest = original
  originalDispatch.clear()
  if (originalConnect) net.Socket.prototype.connect = originalConnect
  if (originalFetch) globalThis.fetch = originalFetch
  originalConnect = undefined
  originalFetch = undefined
  current = undefined
}
