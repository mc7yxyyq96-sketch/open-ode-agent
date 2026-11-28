/**
 * BL-355b: shape a structured draft preview for an outbound / irreversible permission ask so the UI can show
 * "this will be sent to X: …" with Edit / Send / Cancel instead of a generic Allow Bash prompt.
 * Clean-room: heuristics for common shell / MCP forms only; never executes anything.
 */
import { OUTBOUND_WHY, shellWords, type OutboundWhy } from './outbound'

export type OutboundDraftKind = 'mail' | 'push' | 'web' | 'publish' | 'remote' | 'cloud' | 'mcp' | 'other'

/** structured preview attached to permission.request when the outbound gate asks */
export interface OutboundDraft {
  kind: OutboundDraftKind
  /** recipient, URL, remote/branch, host, or MCP tool short name */
  target?: string
  subject?: string
  /** message body / payload / command (truncated) */
  body: string
  tool: string
  why: OutboundWhy
}

const BODY_MAX = 1200

function clip(s: string, n = BODY_MAX): string {
  const t = s.replace(/\s+$/u, '')
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

function baseName(p: string): string {
  return p.replace(/\\/g, '/').split('/').pop()!.replace(/\.exe$/i, '').toLowerCase()
}

function whyOf(reason: string): OutboundWhy | null {
  const m = /^dangerous command: (.+)$/.exec(reason)
  if (!m) return null
  return (OUTBOUND_WHY as readonly string[]).includes(m[1]!) ? (m[1] as OutboundWhy) : null
}

function kindOf(why: OutboundWhy): OutboundDraftKind {
  if (why === 'sends an e-mail') return 'mail'
  if (why === 'pushes code to a remote') return 'push'
  if (why === 'sends data to a web service') return 'web'
  if (why === 'publishes a package or image') return 'publish'
  if (why === 'runs commands on, or copies files to, another machine') return 'remote'
  if (why === 'changes a cluster, cloud account or hosted service' || why === 'changes something on GitHub') return 'cloud'
  if (why === 'sends, posts, pays or deletes through an MCP tool') return 'mcp'
  return 'other'
}

/** pull `-s subject` / `--subject=` and bare recipients from a mailer command */
function mailParts(cmd: string): { target?: string; subject?: string; body?: string } {
  const w = shellWords(cmd)
  let subject: string | undefined
  const recipients: string[] = []
  let skip = 0
  for (let i = 1; i < w.length; i++) {
    if (skip) {
      skip--
      continue
    }
    const a = w[i]!
    if (a === '-s' || a === '--subject') {
      subject = w[++i]
      continue
    }
    if (a.startsWith('--subject=')) {
      subject = a.slice(10)
      continue
    }
    if (a === '-c' || a === '-b' || a === '-a' || a === '--attach' || a === '-A') {
      skip = 1
      continue
    }
    if (a.startsWith('-')) continue
    if (a.includes('@') || /^[\w.-]+$/.test(a)) recipients.push(a)
  }
  // body after a heredoc or pipe is hard; keep the command as body fallback
  return { ...(recipients.length ? { target: recipients.join(', ') } : {}), ...(subject !== undefined ? { subject } : {}) }
}

/** first http(s) URL and a -d/--data/--json payload from curl-like commands */
function webParts(cmd: string): { target?: string; body?: string } {
  const w = shellWords(cmd)
  let target: string | undefined
  let body: string | undefined
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (!target && /^(?:https?:\/\/|[\w.-]+\.[a-z]{2,}(?:[:/]|$))/i.test(a) && !a.startsWith('-')) target = a
    if (a === '-d' || a === '--data' || a === '--data-raw' || a === '--data-binary' || a === '--data-urlencode' || a === '--json' || a === '-F' || a === '--form') {
      body = w[i + 1]
      i++
    } else if (/^(?:--data|--data-raw|--data-binary|--data-urlencode|--json|--form)=/.test(a)) {
      body = a.replace(/^[^=]+=/, '')
    } else if (/^-d./.test(a) && !a.startsWith('--')) body = a.slice(2)
  }
  return { ...(target ? { target } : {}), ...(body !== undefined ? { body } : {}) }
}

function pushTarget(cmd: string): string | undefined {
  const w = shellWords(cmd)
  const head = baseName(w[0] ?? '')
  if (head !== 'git') return undefined
  // git push [options] [<repository> [<refspec>…]]
  const rest: string[] = []
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree') {
      i++
      continue
    }
    if (a.startsWith('-')) continue
    if (a === 'push') continue
    rest.push(a)
  }
  return rest.length ? rest.join(' ') : 'origin'
}

function remoteHost(cmd: string): string | undefined {
  const w = shellWords(cmd)
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (a.startsWith('-')) continue
    return a
  }
  return undefined
}

function mcpShort(tool: string): string {
  const m = /^mcp__([^_]+)__([^]+)$/.exec(tool)
  return m ? `${m[1]}/${m[2]}` : tool
}

function inputField(input: unknown, keys: string[]): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return v
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(', ')
  }
  return undefined
}

function inputBody(input: unknown): string | undefined {
  const text = inputField(input, ['body', 'text', 'message', 'content', 'markdown', 'html', 'payload', 'data'])
  if (text) return text
  if (input == null) return undefined
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return String(input)
  }
}

/**
 * Build a draft card payload when `reason` is an outbound-gate why string.
 * Returns undefined for other safety reasons (sudo, rm -rf, …) so the generic safety card stays.
 */
export function shapeOutboundDraft(
  s: { tool: string; command?: string; input?: unknown },
  reason: string,
): OutboundDraft | undefined {
  const why = whyOf(reason)
  if (!why) return undefined
  const kind = kindOf(why)
  const tool = s.tool
  const cmd = s.command?.trim() ?? ''

  if (kind === 'mcp' || tool.startsWith('mcp__')) {
    const target =
      inputField(s.input, ['to', 'recipient', 'recipients', 'channel', 'chat_id', 'user', 'email', 'address', 'url', 'repo', 'repository']) ??
      mcpShort(tool)
    const subject = inputField(s.input, ['subject', 'title', 'summary'])
    const body = clip(inputBody(s.input) ?? mcpShort(tool))
    return { kind: 'mcp', target, ...(subject ? { subject } : {}), body, tool, why }
  }

  if (kind === 'mail' && cmd) {
    const m = mailParts(cmd)
    return {
      kind: 'mail',
      ...(m.target ? { target: m.target } : {}),
      ...(m.subject ? { subject: m.subject } : {}),
      body: clip(m.body ?? cmd),
      tool,
      why,
    }
  }

  if (kind === 'web' && cmd) {
    const w = webParts(cmd)
    return { kind: 'web', ...(w.target ? { target: w.target } : {}), body: clip(w.body ?? cmd), tool, why }
  }

  if (kind === 'push' && cmd) {
    const target = pushTarget(cmd)
    return { kind: 'push', ...(target ? { target } : {}), body: clip(cmd), tool, why }
  }

  if (kind === 'remote' && cmd) {
    const target = remoteHost(cmd)
    return { kind: 'remote', ...(target ? { target } : {}), body: clip(cmd), tool, why }
  }

  // publish / cloud / other: command or tool name as body
  const target =
    kind === 'cloud'
      ? shellWords(cmd).slice(0, 4).join(' ') || undefined
      : kind === 'publish'
        ? shellWords(cmd).slice(0, 3).join(' ') || undefined
        : undefined
  return {
    kind,
    ...(target ? { target } : {}),
    body: clip(cmd || tool),
    tool,
    why,
  }
}

/** English headline key material for UIs (they translate via templates) */
export function outboundDraftHeadlineKey(d: Pick<OutboundDraft, 'kind' | 'target'>): string {
  if (d.kind === 'mail') return d.target ? 'This will be sent to {target}' : 'This will send an e-mail'
  if (d.kind === 'push') return d.target ? 'This will push code to {target}' : 'This will push code to a remote'
  if (d.kind === 'web') return d.target ? 'This will send data to {target}' : 'This will send data to a web service'
  if (d.kind === 'publish') return 'This will publish a package or image'
  if (d.kind === 'remote') return d.target ? 'This will run on or copy to {target}' : 'This will reach another machine'
  if (d.kind === 'cloud') return 'This will change GitHub, a cluster or a cloud account'
  if (d.kind === 'mcp') return d.target ? 'This will send through {target}' : 'This MCP tool sends, posts, pays or deletes'
  return 'Review this outbound action'
}
