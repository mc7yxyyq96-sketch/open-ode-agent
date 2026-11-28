/**
 * Outbound redaction (脱敏): before a request goes to a model, sensitive values are replaced with stable placeholders
 * (`<SECRET_1>`, `<EMAIL_2>`…). The mapping lives only in this process's memory; model answers and tool-call
 * arguments are restored before the user sees them or a tool runs. This is NOT encryption: the model still sees the
 * rest of the text. Zero data egress needs a local or intranet model.
 */
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4Middleware, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { wrapLanguageModel } from 'ai'
import { knownSecretValues, MIN_SECRET_LENGTH, SECRET_PATTERNS } from '../secrets/redact'
import type { RedactionKind } from './config'
import { isLoopbackAddress, isPrivateAddress } from './egress'

const LABEL: Record<RedactionKind, string> = { secret: 'SECRET', email: 'EMAIL', phone: 'PHONE', ip: 'IP', host: 'HOST', term: 'TERM' }
const PLACEHOLDER = /<(SECRET|EMAIL|PHONE|IP|HOST|TERM)_(\d+)>/g
/** an unfinished placeholder at the end of a streamed chunk (`<SEC`, `<EMAIL_1`) */
const PARTIAL_TAIL = /<(?:[A-Z]{0,6}(?:_\d{0,6})?)?$/

/** Kinds in priority order: when two findings overlap, the earlier kind wins. */
const PRIORITY: RedactionKind[] = ['secret', 'email', 'term', 'host', 'ip', 'phone']

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const PHONES = [
  /(?<![\d+])(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}(?!\d)/g, // mainland mobile
  /(?<![\d-])0\d{2,3}-\d{7,8}(?!\d)/g, // landline with area code
  /(?<![\w+])\+\d{1,3}[-\s]\(?\d{1,4}\)?(?:[-\s]\d{2,4}){2,4}(?!\d)/g, // international, separated groups
]
const IPV4 = /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w]|\.\d)/g
const IPV6 = /(?<![\w:.])(?:[0-9A-Fa-f]{1,4}:){1,7}(?::|[0-9A-Fa-f]{1,4})(?:[0-9A-Fa-f]{0,4}:?){0,6}(?![\w:])/g
/** labelled secrets the key-format patterns miss: `password: hunter22`, `密码：abc123` */
const LABELLED = /((?:\b(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key)\b|密码|口令|密钥|令牌)\s*(?:is\s+|[:：=]\s*)["'“]?)([^\s"'”,;，；]{4,})/gi
const INTERNAL_TLDS = ['internal', 'intranet', 'corp', 'lan', 'local', 'home.arpa']

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

interface Finding {
  start: number
  end: number
  kind: RedactionKind
}

export interface RedactorOptions {
  kinds?: RedactionKind[]
  internalDomains?: string[]
  terms?: string[]
  /** extra exact secret values (default: registered keys + secret-looking environment variables) */
  secrets?: () => string[]
}

function validV6(s: string): boolean {
  if (!s.includes('::') && s.split(':').length !== 8) return false
  if (s === '::' || s === '::1') return false
  const digits = s.replace(/:/g, '')
  if (digits.length < 4) return false
  const halves = s.split('::')
  if (halves.length > 2) return false
  return s.split(':').every((g) => g === '' || /^[0-9a-f]{1,4}$/i.test(g))
}

export class Redactor {
  private readonly kinds: Set<RedactionKind>
  private readonly toPh = new Map<string, string>()
  private readonly fromPh = new Map<string, string>()
  private readonly count: Record<RedactionKind, number> = { secret: 0, email: 0, phone: 0, ip: 0, host: 0, term: 0 }
  private termRe?: RegExp
  private hostRe?: RegExp
  private readonly secrets: () => string[]

  constructor(o: RedactorOptions = {}) {
    this.kinds = new Set(o.kinds ?? PRIORITY)
    this.secrets = o.secrets ?? (() => knownSecretValues())
    const terms = [...new Set((o.terms ?? []).map((t) => t.trim()).filter((t) => t.length >= 2))].sort((a, b) => b.length - a.length)
    if (terms.length)
      this.termRe = new RegExp(terms.map((t) => (/^[\w]/.test(t) ? '(?<![A-Za-z0-9_])' : '') + escapeRe(t) + (/[\w]$/.test(t) ? '(?![A-Za-z0-9_])' : '')).join('|'), 'giu')
    const domains = [...new Set([...(o.internalDomains ?? []).map((d) => d.trim().toLowerCase().replace(/^\*?\./, '')).filter(Boolean), ...INTERNAL_TLDS])]
    this.hostRe = new RegExp(`(?<![\\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)*(?:${domains.map((d) => (INTERNAL_TLDS.includes(d) ? `[a-z0-9-]+\\.${escapeRe(d)}` : escapeRe(d))).join('|')})(?![\\w-]|\\.[a-z0-9])`, 'gi')
  }

  /** How many distinct values of each kind were replaced so far (never the values). */
  stats(): Record<RedactionKind, number> {
    return { ...this.count }
  }

  /** Forget the mapping (e.g. when a chat closes). Placeholders already sent can't be restored afterwards. */
  clear(): void {
    this.toPh.clear()
    this.fromPh.clear()
    for (const k of Object.keys(this.count) as RedactionKind[]) this.count[k] = 0
  }

  private find(text: string): Finding[] {
    const found: Record<RedactionKind, Finding[]> = { secret: [], email: [], phone: [], ip: [], host: [], term: [] }
    const add = (kind: RedactionKind, start: number, end: number) => end > start && found[kind].push({ start, end, kind })
    const scan = (kind: RedactionKind, re: RegExp, valueGroup?: number, check?: (v: string) => boolean) => {
      re.lastIndex = 0
      for (let m = re.exec(text); m; m = re.exec(text)) {
        if (m[0] === '') {
          re.lastIndex++
          continue
        }
        const value = valueGroup ? m[valueGroup] : m[0]
        if (!value || (check && !check(value))) continue
        const start = m.index + m[0].length - value.length
        add(kind, start, start + value.length)
      }
    }
    if (this.kinds.has('secret')) {
      for (const v of this.secrets()) {
        if (v.length < MIN_SECRET_LENGTH) continue
        for (let i = text.indexOf(v); i >= 0; i = text.indexOf(v, i + v.length)) add('secret', i, i + v.length)
      }
      for (const p of SECRET_PATTERNS) {
        const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : `${p.re.flags}g`)
        for (let m = re.exec(text); m; m = re.exec(text)) {
          const prefix = p.keepPrefix && typeof m[1] === 'string' ? m[1].length : 0
          add('secret', m.index + prefix, m.index + m[0].length)
        }
      }
      scan('secret', LABELLED, 2, (v) => !/^<[A-Z]+_\d+>$/.test(v) && !/^(?:true|false|null|none|undefined|\*+|x+)$/i.test(v))
    }
    if (this.kinds.has('email')) scan('email', EMAIL)
    if (this.kinds.has('term') && this.termRe) scan('term', this.termRe)
    if (this.kinds.has('host') && this.hostRe) scan('host', this.hostRe)
    if (this.kinds.has('ip')) {
      scan('ip', IPV4, undefined, (v) => !isLoopbackAddress(v) && v !== '0.0.0.0' && !/^255\./.test(v))
      scan('ip', IPV6, undefined, (v) => validV6(v) && !isLoopbackAddress(v))
    }
    if (this.kinds.has('phone')) for (const re of PHONES) scan('phone', re)
    // priority first, then position: a finding is kept when it does not overlap one already kept
    const kept: Finding[] = []
    for (const kind of PRIORITY) for (const f of found[kind]) if (!kept.some((k) => f.start < k.end && k.start < f.end)) kept.push(f)
    return kept.sort((a, b) => a.start - b.start)
  }

  private placeholder(kind: RedactionKind, value: string): string {
    const key = `${kind}\u0000${value}`
    let ph = this.toPh.get(key)
    if (!ph) {
      this.count[kind]++
      ph = `<${LABEL[kind]}_${this.count[kind]}>`
      this.toPh.set(key, ph)
      this.fromPh.set(ph, value)
    }
    return ph
  }

  /** Replace sensitive values with placeholders. The same value always gets the same placeholder. */
  mask(text: string): string {
    if (!text) return text
    const found = this.find(text)
    if (!found.length) return text
    let out = ''
    let at = 0
    for (const f of found) {
      out += text.slice(at, f.start) + this.placeholder(f.kind, text.slice(f.start, f.end))
      at = f.end
    }
    return out + text.slice(at)
  }

  /** Put the original values back. `json` = the text is the inside of a JSON string (values are escaped). */
  unmask(text: string, json = false): string {
    if (!text || !text.includes('<')) return text
    return text.replace(PLACEHOLDER, (m) => {
      const v = this.fromPh.get(m)
      if (v === undefined) return m
      return json ? JSON.stringify(v).slice(1, -1) : v
    })
  }

  maskDeep<T>(value: T, skipKeys: ReadonlySet<string> = NO_SKIP): T {
    return walk(value, (s) => this.mask(s), skipKeys) as T
  }

  unmaskDeep<T>(value: T): T {
    return walk(value, (s) => this.unmask(s), NO_SKIP) as T
  }

  /** Restore a JSON-encoded tool input: parse, restore every string, encode again (falls back to plain text). */
  unmaskJson(json: string): string {
    if (!json.includes('<')) return json
    try {
      return JSON.stringify(this.unmaskDeep(JSON.parse(json)))
    } catch {
      return this.unmask(json, true)
    }
  }

  /** A streaming restorer: holds back an unfinished placeholder at the end of a chunk until the next one. */
  stream(json = false): { push(delta: string): string; flush(): string } {
    let pending = ''
    return {
      push: (delta: string) => {
        const s = pending + delta
        const tail = PARTIAL_TAIL.exec(s)
        const cut = tail && s.length - tail.index <= 16 ? tail.index : s.length
        pending = s.slice(cut)
        return this.unmask(s.slice(0, cut), json)
      },
      flush: () => {
        const s = pending
        pending = ''
        return this.unmask(s, json)
      },
    }
  }
}

const NO_SKIP: ReadonlySet<string> = new Set()

function walk(v: unknown, f: (s: string) => string, skip: ReadonlySet<string>, depth = 0): unknown {
  if (typeof v === 'string') return f(v)
  if (depth > 64 || v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map((x) => walk(x, f, skip, depth + 1))
  if (v instanceof Uint8Array || v instanceof Date || v instanceof URL || v instanceof ArrayBuffer) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    // file parts: bytes, URLs and provider references are kept; an inline text document is content and is masked
    const inlineText = k === 'data' && !!x && typeof x === 'object' && (x as { type?: unknown }).type === 'text'
    out[k] = skip.has(k) && !inlineText ? x : walk(x, f, skip, depth + 1)
  }
  return out
}

/** Prompt fields that are structure, ids or binary data, never user content. */
const PROMPT_SKIP: ReadonlySet<string> = new Set(['type', 'role', 'toolCallId', 'toolName', 'mediaType', 'providerOptions', 'data', 'id', 'approvalId'])

export function maskCallOptions(r: Redactor, params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  return {
    ...params,
    prompt: r.maskDeep(params.prompt, PROMPT_SKIP),
    ...(params.tools ? { tools: params.tools.map((t) => (t.type === 'function' && t.description ? { ...t, description: r.mask(t.description) } : t)) } : {}),
  }
}

function unmaskContent(r: Redactor, c: LanguageModelV4Content): LanguageModelV4Content {
  if (c.type === 'text' || c.type === 'reasoning') return { ...c, text: r.unmask(c.text) }
  if (c.type === 'tool-call') return { ...c, input: r.unmaskJson(c.input) }
  return c
}

/** ai-sdk middleware: mask the prompt, restore text, reasoning and tool-call inputs (streamed and not). */
export function redactionMiddleware(r: Redactor): LanguageModelV4Middleware {
  return {
    specificationVersion: 'v4',
    transformParams: async ({ params }) => maskCallOptions(r, params),
    wrapGenerate: async ({ doGenerate }) => {
      const res = await doGenerate()
      return { ...res, content: res.content.map((c) => unmaskContent(r, c)) }
    },
    wrapStream: async ({ doStream }) => {
      const { stream, ...rest } = await doStream()
      const open = new Map<string, { kind: 'text-delta' | 'reasoning-delta' | 'tool-input-delta'; s: ReturnType<Redactor['stream']> }>()
      const restorer = (id: string, kind: 'text-delta' | 'reasoning-delta' | 'tool-input-delta') => {
        let e = open.get(`${kind}:${id}`)
        if (!e) open.set(`${kind}:${id}`, (e = { kind, s: r.stream(kind === 'tool-input-delta') }))
        return e.s
      }
      const flush = (id: string, kind: 'text-delta' | 'reasoning-delta' | 'tool-input-delta', ctl: TransformStreamDefaultController<LanguageModelV4StreamPart>) => {
        const e = open.get(`${kind}:${id}`)
        if (!e) return
        open.delete(`${kind}:${id}`)
        const rest = e.s.flush()
        if (rest) ctl.enqueue({ type: kind, id, delta: rest } as LanguageModelV4StreamPart)
      }
      const t = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(part, ctl) {
          switch (part.type) {
            case 'text-delta':
            case 'reasoning-delta':
            case 'tool-input-delta': {
              const d = restorer(part.id, part.type).push(part.delta)
              if (d) ctl.enqueue({ ...part, delta: d })
              return
            }
            case 'text-end':
              flush(part.id, 'text-delta', ctl)
              break
            case 'reasoning-end':
              flush(part.id, 'reasoning-delta', ctl)
              break
            case 'tool-input-end':
              flush(part.id, 'tool-input-delta', ctl)
              break
            case 'tool-call':
              ctl.enqueue({ ...part, input: r.unmaskJson(part.input) })
              return
            case 'finish':
              for (const key of [...open.keys()]) {
                const [kind, ...id] = key.split(':')
                flush(id.join(':'), kind as 'text-delta', ctl)
              }
              break
          }
          ctl.enqueue(part)
        },
        flush(ctl) {
          for (const key of [...open.keys()]) {
            const [kind, ...id] = key.split(':')
            flush(id.join(':'), kind as 'text-delta', ctl)
          }
        },
      })
      return { ...rest, stream: stream.pipeThrough(t) }
    },
  }
}

/** Wrap a model so everything it sends is redacted and everything it answers is restored. */
export function withRedaction<M>(model: M, r: Redactor | undefined): M {
  if (!r || typeof model !== 'object' || model === null) return model
  return wrapLanguageModel({ model: model as unknown as LanguageModelV4, middleware: redactionMiddleware(r) }) as unknown as M
}

/** True when a model endpoint is on this machine or a private network (used by `skipForLocalModels`). */
export function isLocalEndpoint(baseURL: string | undefined): boolean {
  if (!baseURL) return false
  try {
    const h = new URL(baseURL).hostname.replace(/^\[|\]$/g, '')
    return isLoopbackAddress(h) || isPrivateAddress(h)
  } catch {
    return false
  }
}
