/**
 * BL-097: secret redaction for logs, transcripts and exports.
 *
 * Two layers:
 * - exact values: the user's real keys (secret-looking environment variables, keys handed to the server by the
 *   desktop key vault). These are replaced everywhere, including tool output the model sees, since a real key in a
 *   transcript is always a leak.
 * - patterns: well-known key formats (OpenAI, Anthropic, GitHub, AWS, Slack, Google, private key blocks, bearer
 *   tokens, `NAME_TOKEN=value` assignments). Used for things that leave the app (exports, logs, the audit trail);
 *   not applied to tool output, where a fake key in a test fixture must stay editable.
 */

export const REDACTED = '[REDACTED]'

/** Environment variable names whose values are treated as secrets. */
export const SECRET_ENV_NAME = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?|AUTH|PAT|PRIVATE_KEY|ACCESS_KEY)(?:_|$)|^(?:[A-Z0-9]+_)*(?:APIKEY|SECRETKEY)$/i

/** Values shorter than this are never registered (too likely to collide with ordinary text). */
export const MIN_SECRET_LENGTH = 8

const NOT_SECRET = /^(?:true|false|null|undefined|none|yes|no|on|off|\d{1,12}|https?:\/\/\S*|\/[\w./-]*)$/i

interface Pattern {
  name: string
  re: RegExp
  /** keep the first capture group (e.g. `Authorization: Bearer `) and redact the rest */
  keepPrefix?: boolean
}

/** Well-known secret formats. Order matters: specific prefixes before the generic assignment rule. */
export const SECRET_PATTERNS: Pattern[] = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  { name: 'anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'openai', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'github', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { name: 'gitlab', re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { name: 'slack', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: 'google', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'stripe', re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: 'huggingface', re: /\bhf_[A-Za-z0-9]{30,}/g },
  { name: 'npm', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { name: 'bearer', re: /(\b(?:Authorization|Proxy-Authorization)["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, keepPrefix: true },
  { name: 'url-credentials', re: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]{4,}(?=@)/gi, keepPrefix: true },
  {
    name: 'assignment',
    re: /(\b[A-Za-z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)(?!\[REDACTED\]|process\.env|os\.environ|\$|<|%|\d+(?![^\s"'`,;}{]))[^\s"'`,;}{]{8,}/gi,
    keepPrefix: true,
  },
]

const registered = new Set<string>()
let envScanned: NodeJS.ProcessEnv | undefined
const envValues = new Set<string>()

/** True when `name=value` looks like a secret environment variable worth redacting. */
export function isSecretEnv(name: string, value: string | undefined): value is string {
  if (!value) return false
  const v = value.trim()
  return SECRET_ENV_NAME.test(name) && v.length >= MIN_SECRET_LENGTH && !NOT_SECRET.test(v)
}

/** Secret values found in an environment (exact values; never logged). */
export function secretEnvValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(env)) if (isSecretEnv(k, v)) out.push(v!.trim())
  return out
}

/** Register a secret value (e.g. a key from the desktop key vault) so every redaction hides it. */
export function registerSecret(value: string | undefined | null): void {
  const v = value?.trim()
  if (v && v.length >= MIN_SECRET_LENGTH && !registered.has(v)) (registered.add(v), changed.forEach((f) => f()))
}

// INV-7j: told when a new value is registered (never which one) — the desktop's secret hints are reloaded right away
const changed = new Set<() => void>()
export function onSecretsChanged(f: () => void): () => void {
  changed.add(f)
  return () => void changed.delete(f)
}

/** Forget one registered value, or all of them (tests). */
export function unregisterSecret(value?: string): void {
  if (value === undefined) registered.clear()
  else registered.delete(value.trim())
}

function knownValues(env: NodeJS.ProcessEnv | undefined): string[] {
  const e = env ?? process.env
  // re-scan when the env object changes (tests) — process.env is scanned once and refreshed on demand
  if (envScanned !== e) {
    envValues.clear()
    for (const v of secretEnvValues(e)) envValues.add(v)
    envScanned = e
  }
  // longest first so a key that contains another key is hidden whole
  return [...new Set([...registered, ...envValues])].sort((a, b) => b.length - a.length)
}

/** INV-7i: the exact values every redaction hides (registered key-vault values + secret env values). Server-side only:
 * the desktop gets salted hashes of these (`/api/secret-hints`), never the values. */
export const knownSecretValues = (env?: NodeJS.ProcessEnv): string[] => knownValues(env)

/** INV-7i: only well-known key formats (no `NAME=value` guess, no address hiding) — for prose and code a person reads,
 * where a guess would change ordinary code (`token: getToken()`). */
export function redactKeyFormats(text: string): string {
  if (!text) return text
  let out = text
  for (const p of SECRET_PATTERNS) if (p.name !== 'assignment') out = out.replace(p.re, (m, prefix) => (p.keepPrefix && typeof prefix === 'string' ? prefix + REDACTED : REDACTED))
  return out
}

/** Re-read secret values from the environment (call after changing process.env). */
export function refreshSecretEnv(): void {
  envScanned = undefined
}

export interface RedactOptions {
  /** also redact well-known key formats (default true); false = only exact known values */
  patterns?: boolean
  /** environment to take secret values from (default process.env) */
  env?: NodeJS.ProcessEnv
  /** extra exact values to hide */
  extra?: string[]
}

/** Replace secrets in `text` with `[REDACTED]`. */
export function redactSecrets(text: string, o: RedactOptions = {}): string {
  if (!text) return text
  let out = text
  const values = o.extra?.length ? [...o.extra.filter((v) => v && v.length >= MIN_SECRET_LENGTH), ...knownValues(o.env)] : knownValues(o.env)
  for (const v of values) if (out.includes(v)) out = out.split(v).join(REDACTED)
  if (o.patterns !== false)
    for (const p of SECRET_PATTERNS) out = out.replace(p.re, (m, prefix) => (p.keepPrefix && typeof prefix === 'string' ? prefix + REDACTED : REDACTED))
  return out
}

/** Count of secrets `redactSecrets` would hide (for reports; never returns the values). */
export function countSecrets(text: string, o: RedactOptions = {}): number {
  if (!text) return 0
  const r = redactSecrets(text, o)
  return r === text ? 0 : r.split(REDACTED).length - 1 - (text.split(REDACTED).length - 1)
}

/** Redact every string inside a JSON-like value (objects and arrays are copied, other values kept). */
export function redactDeep<T>(value: T, o: RedactOptions = {}): T {
  const walk = (v: any, depth: number): any => {
    if (typeof v === 'string') return redactSecrets(v, o)
    if (depth > 64 || v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    if (v instanceof Uint8Array || v instanceof Date || v instanceof URL) return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, depth + 1)
    return out
  }
  return walk(value, 0)
}
