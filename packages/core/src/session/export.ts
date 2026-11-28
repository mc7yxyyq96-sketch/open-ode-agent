import type { ModelMessage } from 'ai'
import type { SessionMeta } from './store'
import { REDACTED, redactDeep, redactSecrets } from '../secrets/redact'

export type ExportFormat = 'markdown' | 'json'

export interface SessionExport {
  format: ExportFormat
  /** suggested file name, e.g. `fix-flaky-test-1a2b3c4d.md` */
  filename: string
  mimeType: string
  content: string
  /** BL-097b: how many secrets the export hid (0 when redaction is off) */
  redacted: number
}

/** Longest tool output kept in a Markdown export (the JSON export keeps everything). */
export const EXPORT_RESULT_LIMIT = 4000

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g

/** A code fence longer than any backtick run inside `text`. */
function fence(text: string, lang = ''): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const f = '`'.repeat(longest + 1)
  return `${f}${lang}\n${text.replace(/\n+$/, '')}\n${f}`
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s)

function resultText(output: any): string {
  const v = output?.value
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((p: any) => (typeof p?.text === 'string' ? p.text : JSON.stringify(p))).join('\n')
  return JSON.stringify(v ?? output ?? '', null, 2)
}

/** File-system safe slug of a title (ASCII letters/digits and CJK kept). */
export function exportSlug(title: string | undefined): string {
  const s = (title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')
  return s || 'session'
}

export function exportFilename(meta: Pick<SessionMeta, 'id' | 'title'>, format: ExportFormat): string {
  return `${exportSlug(meta.title)}-${meta.id.slice(0, 8)}.${format === 'json' ? 'json' : 'md'}`
}

/** One line per tool call: the most telling input (path, command, pattern) or the JSON input. */
function callLine(name: string, input: any): string {
  const key = ['file_path', 'path', 'command', 'pattern', 'url', 'description', 'query'].find((k) => typeof input?.[k] === 'string' && input[k])
  return key ? `**${name}** \`${String(input[key]).replace(/`/g, "'").slice(0, 200)}\`` : `**${name}**`
}

/**
 * A readable Markdown transcript: title and facts, then "You" / "Agent" turns. Thinking and tool
 * results go in collapsed `<details>` blocks; hidden `<system-reminder>` context is left out.
 */
export function sessionToMarkdown(meta: SessionMeta, messages: ModelMessage[], now = new Date()): string {
  const out: string[] = [`# ${meta.title?.trim() || 'Untitled session'}`, '']
  const facts = [`Folder \`${meta.cwd}\``, `Model \`${meta.model}\``, `Started ${meta.createdAt.slice(0, 16).replace('T', ' ')} UTC`, `Exported ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`]
  out.push(`> ${facts.join(' · ')}`)
  if (meta.forkedFrom) out.push(`>`, `> Forked from “${meta.forkedFrom.title || meta.forkedFrom.id.slice(0, 8)}” (\`${meta.forkedFrom.id.slice(0, 8)}\`)`)
  out.push('')
  let last: 'user' | 'assistant' | undefined
  for (const m of messages) {
    const c: any = (m as any).content
    if (m.role === 'user') {
      const text = (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n') : '').replace(REMINDER, '').trim()
      if (!text) continue
      out.push('## You', '', text, '')
      last = 'user'
    } else if (m.role === 'assistant') {
      const parts: any[] = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []
      const body: string[] = []
      for (const p of parts) {
        if (p.type === 'text' && p.text?.trim()) body.push(p.text.trim())
        else if (p.type === 'reasoning' && p.text?.trim()) body.push(`<details><summary>Thinking</summary>\n\n${p.text.trim()}\n\n</details>`)
        else if (p.type === 'tool-call') body.push(`- ${callLine(p.toolName, p.input)}`)
      }
      if (!body.length) continue
      if (last !== 'assistant') out.push('## Agent', '')
      out.push(body.join('\n\n'), '')
      last = 'assistant'
    } else if (m.role === 'tool') {
      for (const p of Array.isArray(c) ? c : []) {
        if (p.type !== 'tool-result') continue
        const text = resultText(p.output).trim()
        if (!text) continue
        out.push(`<details><summary>${p.toolName} result</summary>`, '', fence(clip(text, EXPORT_RESULT_LIMIT)), '', '</details>', '')
      }
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

/** The full session (meta + raw messages) as versioned JSON, for archiving or re-import. */
export function sessionToJson(meta: SessionMeta, messages: ModelMessage[], now = new Date()): string {
  return JSON.stringify({ format: 'agent-session', version: 1, exportedAt: now.toISOString(), meta, messages }, null, 2) + '\n'
}

export interface ExportOptions {
  /** BL-097: hide secrets (known key values and well-known key formats); default true */
  redact?: boolean
}

/**
 * An export is meant to leave the app, so secrets are redacted by default: the Markdown text as a whole, and every
 * string inside the JSON (so the file stays valid JSON).
 */
export function exportSession(meta: SessionMeta, messages: ModelMessage[], format: ExportFormat, now = new Date(), o: ExportOptions = {}): SessionExport {
  const redact = o.redact !== false
  const marks = (t: string) => t.split(REDACTED).length - 1
  if (format === 'json') {
    const raw = sessionToJson(meta, messages, now)
    const content = redact ? sessionToJson(redactDeep(meta), redactDeep(messages), now) : raw
    return { format, filename: exportFilename(meta, format), mimeType: 'application/json', content, redacted: redact ? Math.max(0, marks(content) - marks(raw)) : 0 }
  }
  const md = sessionToMarkdown(meta, messages, now)
  const content = redact ? redactSecrets(md) : md
  return { format, filename: exportFilename(meta, format), mimeType: 'text/markdown', content, redacted: redact ? Math.max(0, marks(content) - marks(md)) : 0 }
}
