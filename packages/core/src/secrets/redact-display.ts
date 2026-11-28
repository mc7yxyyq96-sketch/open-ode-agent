import { isSecretEnv, REDACTED, redactSecrets, SECRET_ENV_NAME, SECRET_PATTERNS, type RedactOptions } from './redact'
/**
 * INV-3a: one redaction for text a person is shown — a command, a diff, a tool card, a reminder. It builds on the
 * BL-097 rules (`redactSecrets`: registered values, secret env values and well-known key formats) and adds what a
 * line of shell or a diff needs: `NAME=value` / `name: value` lines whose name or value looks secret, inline
 * assignments (`DEPLOY_TOKEN=… ./deploy`, `export X=…`), secret flags (`--token …`, `--password=…`) and private key
 * blocks spread over several lines. Lines are kept (a diff keeps its shape and its +/-/space prefixes).
 *
 * Pure: no I/O. The only outside state it reads is what `redactSecrets` reads (values registered with
 * `registerSecret` and the secret-looking variables of `o.env ?? process.env`).
 */

export type DisplayKind = 'text' | 'command' | 'diff'
export interface DisplayRedactOptions extends RedactOptions {
  /** 'text' (default): key formats + `NAME=value` lines; 'command': also inline assignments and secret flags;
   * 'diff': a unified diff — each +/-/space line is redacted as a command line and keeps its prefix */
  kind?: DisplayKind
}
export interface DisplayRedaction {
  text: string
  /** how many secrets were hidden (never the values) */
  count: number
}

/** secret-looking: by name (…_TOKEN, API_KEY, PASSWORD…) or by value (known key formats) */
export function isSecretVar(name: string, value: string): boolean {
  if (SECRET_ENV_NAME.test(name) || isSecretEnv(name, value)) return true
  return SECRET_PATTERNS.some((p) => ((p.re.lastIndex = 0), p.re.test(`${name}=${value}`) || ((p.re.lastIndex = 0), p.re.test(value))))
}

const ENV_LINE = /^(\s*(?:export\s+)?["']?)([A-Za-z_][A-Za-z0-9_.-]*)(["']?\s*[=:]\s*)(.+)$/
const INLINE_ASSIGN = /(^|[\s;&|(`])((?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|)`]+)/g
const SECRET_FLAG = /(--?(?:[A-Za-z0-9]+-)*(?:token|password|passwd|secret|api-?key|access-?key|private-?key|credentials?)(?:=|\s+))("[^"]*"|'[^']*'|[^\s"';&|]+)/gi
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
const KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/
const unquote = (v: string) => v.trim().replace(/^["']|["'],?$/g, '')
const isRef = (v: string) => !v || v.includes(REDACTED) || /^\$|^<|^%/.test(v)
const marks = (s: string) => s.split(REDACTED).length - 1

function redactLine(line: string, command: boolean, o: RedactOptions): string {
  const m = ENV_LINE.exec(line)
  // a command line keeps what follows an assignment (`TOKEN=… ./deploy`): the whole-value rule only for a lone value
  if (m && (!command || /^\s*("[^"]*"|'[^']*'|\S+)\s*$/.test(m[4]!)) && !isRef(unquote(m[4]!)) && isSecretVar(m[2]!.toUpperCase().replace(/[.-]/g, '_'), unquote(m[4]!))) line = `${m[1]}${m[2]}${m[3]}${REDACTED}`
  else if (command) {
    line = line.replace(INLINE_ASSIGN, (all, pre: string, exp: string, name: string, value: string) => (!isRef(unquote(value)) && isSecretVar(name, unquote(value)) ? `${pre}${exp}${name}=${REDACTED}` : all))
    line = line.replace(SECRET_FLAG, (all, flag: string, value: string) => (isRef(unquote(value)) || unquote(value).length < 4 ? all : flag + REDACTED))
  }
  return redactSecrets(line, o)
}

/** Hide secrets in a command, a diff or any text shown to a person. Same lines out as in. */
export function redactDisplay(text: string, o: DisplayRedactOptions = {}): DisplayRedaction {
  if (!text) return { text, count: 0 }
  const { kind = 'text', ...ro } = o
  let count = 0
  let inKey = false
  const out = text.split('\n').map((full) => {
    // a diff line keeps its +/-/space prefix; headers and hunk lines only get the plain rules
    const diffBody = kind === 'diff' && /^[+\- ]/.test(full) && !/^(?:\+\+\+|---) /.test(full)
    // INV-7i: a numbered line (the Read tool's `     3\tAPI_KEY=…`) keeps its number and is redacted as a line of its own
    const num = kind !== 'diff' ? /^\s*\d+\t/.exec(full)?.[0] : undefined
    const pre = diffBody ? full[0]! : (num ?? '')
    const line = diffBody ? full.slice(1) : num ? full.slice(num.length) : full
    if (kind === 'diff' && !diffBody) return redactSecrets(full, ro)
    if (inKey) {
      if (KEY_END.test(line)) inKey = false
      return pre + REDACTED
    }
    if (KEY_BEGIN.test(line) && !KEY_END.test(line)) {
      inKey = true
      count++
      return pre + line.slice(0, line.search(KEY_BEGIN)) + REDACTED
    }
    const r = redactLine(line, kind !== 'text', ro)
    count += Math.max(0, marks(r) - marks(line))
    return pre + r
  })
  return { text: out.join('\n'), count }
}

/** `redactDisplay` over every string inside a JSON-like value (copied; numbers, booleans… kept). Default kind 'command'. */
export function redactDisplayDeep<T>(value: T, o: DisplayRedactOptions = {}): { value: T; count: number } {
  let count = 0
  const opts = { kind: 'command' as DisplayKind, ...o }
  const walk = (v: any, depth: number): any => {
    if (typeof v === 'string') {
      const r = redactDisplay(v, opts)
      count += r.count
      return r.text
    }
    if (depth > 64 || v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    if (v instanceof Uint8Array || v instanceof Date || v instanceof URL) return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, depth + 1)
    return out
  }
  return { value: walk(value, 0), count }
}
