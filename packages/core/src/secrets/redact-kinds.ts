// INV-7j: one set of display rules per kind of content, shared by the desktop renderer (lib/mask.ts) and the phone
// gateway (server remote-phone-redact.ts), so both show the same thing:
// - a command → command rules (`redactDisplay` kind 'command': `TOKEN=… ./x`, `--password …`, key formats)
// - a tool's output → output rules (a dotenv line or a quoted config value under a secret-looking name, key formats)
// - a reply / any other text → reply rules (key formats and the exact registered values only — nothing guessed, so
//   ordinary code and Markdown stay as they are)
// Pure: no Node import, safe in the renderer (which passes `env: {}`).
import { REDACTED, redactKeyFormats, redactSecrets, SECRET_ENV_NAME, type RedactOptions } from './redact'
import { isSecretVar, redactDisplay, type DisplayKind } from './redact-display'

export type ContentKind = 'command' | 'output' | 'reply' | 'diff'

/** a reply (or a message, a title…): exact registered values + well-known key formats, nothing guessed */
export const redactReply = (text: string, o: RedactOptions = {}): string => (text ? redactKeyFormats(redactSecrets(text, { ...o, patterns: false })) : text)

// a dotenv line (`DEPLOY_TOKEN=…`, `export X=…`) or a quoted config value (`"password": "…"`) under a secret-looking name;
// code like `key: string` or `password: req.body.password` is not one (lower-case / unquoted), so a Read of code stays
const DOTENV = /^(\s*(?:export\s+)?)([A-Z][A-Z0-9_]*)=(["']?)([^"'\s]+)\3(\s*(?:#.*)?)$/
const QUOTED = /^(\s*["']?)([A-Za-z_][\w.-]*)(["']?\s*[:=]\s*)(["'])([^"'\s]{4,})\4(,?\s*)$/
const JSON_PAIR = /(["'])([A-Za-z_][\w.-]*)\1(\s*:\s*)"([^"\s]{4,})"/g
const PLACEHOLDER = /^(?:\.{2,}|…|<[^>]*>|\$.*|x{3,}|\*+|your[-_].*|changeme|null|none|true|false|\d{1,5})$/i
const GENERIC = /^(?:key|keys|auth|pat|pass)$/i // `key: 'budget'` is a React key / a field name, not a secret
const secretName = (n: string) => SECRET_ENV_NAME.test(n.toUpperCase().replace(/[.-]/g, '_'))
function outputLine(full: string): string {
  const num = /^\s*\d+\t/.exec(full)?.[0] ?? '' // the Read tool's `     3\t` line number is kept
  const line = full.slice(num.length)
  let m = DOTENV.exec(line)
  if (m && !PLACEHOLDER.test(m[4]!) && (secretName(m[2]!) || isSecretVar(m[2]!, m[4]!))) return `${num}${m[1]}${m[2]}=${m[3]}${REDACTED}${m[3]}${m[5]}`
  m = QUOTED.exec(line)
  if (m && !PLACEHOLDER.test(m[5]!) && secretName(m[2]!) && !GENERIC.test(m[2]!)) return `${num}${m[1]}${m[2]}${m[3]}${m[4]}${REDACTED}${m[4]}${m[6]}`
  // JSON on one line: `{ "password": "...", "user": "a" }`
  return num + line.replace(JSON_PAIR, (all, q: string, name: string, sep: string, v: string) => (secretName(name) && !GENERIC.test(name) && !PLACEHOLDER.test(v) ? `${q}${name}${q}${sep}"${REDACTED}"` : all))
}

/** a tool's output (a Read of .env too): secret lines of config, then the reply rules */
export const redactOutput = (text: string, o: RedactOptions = {}): string => (text ? redactReply(text.split('\n').map(outputLine).join('\n'), o) : text)

/** one string by the kind of content it is */
export function redactAs(text: string, kind: ContentKind, o: RedactOptions = {}): string {
  if (!text) return text
  if (kind === 'command' || kind === 'diff') return redactDisplay(text, { ...o, kind: kind as DisplayKind }).text
  return kind === 'output' ? redactOutput(text, o) : redactReply(text, o)
}

const COMMAND_TOOLS = new Set(['Bash', 'BashOutsideSandbox', 'PowerShell', 'BashOutput'])
const DIFF_TOOLS = new Set(['Write', 'Edit', 'ApplyPatch', 'MultiEdit', 'NotebookEdit'])
// field → kind; a field not named here inherits its parent's kind (the top is a reply)
const COMMAND_FIELDS = new Set(['command', 'cmd', 'script'])
// what a person typed back (an answer, an edited draft) — may be a password, so the strict rules
const TYPED_FIELDS = new Set(['reply', 'answer', 'answers', 'draft'])
const OUTPUT_FIELDS = new Set(['output', 'stdout', 'stderr', 'tail', 'result', 'error'])

function fieldKind(key: string, value: unknown, tool: string | undefined, parent: ContentKind): ContentKind {
  if (COMMAND_FIELDS.has(key) || TYPED_FIELDS.has(key)) return 'command'
  const cmdTool = !!tool && COMMAND_TOOLS.has(tool)
  if (key === 'input') return cmdTool ? 'command' : tool && DIFF_TOOLS.has(tool) ? 'output' : parent // a file being written: like a Read of it
  if (OUTPUT_FIELDS.has(key)) return cmdTool ? 'command' : 'output' // a command's output: an inline `echo TOKEN=…` too, as the desktop's command card
  if (key === 'preview') return cmdTool ? 'command' : tool && DIFF_TOOLS.has(tool) ? 'diff' : 'output'
  if (typeof value === 'string' && value.startsWith('$ ')) return 'command' // a bot's step / activity line `$ cmd`
  return parent
}

/**
 * A JSON value (a chat, a bot, a live event) with each string redacted by the kind of content it is: a command (a
 * `command` field, a Bash call's `input`, a `$ …` step line, a command's output) by command rules, other tool output
 * by output rules, everything else by reply rules. The kind is told from the field name and the object's tool
 * (`name` / `toolName` / `tool`).
 */
export function redactTyped<T>(value: T, o: RedactOptions = {}, top: ContentKind = 'reply'): T {
  const walk = (v: any, kind: ContentKind, depth: number): any => {
    if (typeof v === 'string') return redactAs(v, kind, o)
    if (depth > 64 || v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map((x) => walk(x, kind, depth + 1))
    if (v instanceof Uint8Array || v instanceof Date || v instanceof URL) return v
    const t = [v.name, v.toolName, v.tool].find((x) => typeof x === 'string') as string | undefined
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, fieldKind(k, x, t, kind), depth + 1)
    return out
  }
  return walk(value, top, 0)
}
