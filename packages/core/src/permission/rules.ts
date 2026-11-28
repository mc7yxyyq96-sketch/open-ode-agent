import picomatch from 'picomatch'
import path from 'node:path'

/**
 * A parsed permission rule such as `Bash(git status*)`, `Edit(src/**)`, `Read(.env*)`, `WebFetch`,
 * or for MCP tools `mcp__github` (whole server), `mcp__github__*` or `mcp__github__get_issue`.
 */
export interface Rule {
  raw: string
  tool: string
  pattern?: string
}

export function parseRule(raw: string): Rule {
  const m = /^\s*([A-Za-z_*][\w*-]*)\s*(?:\((.*)\))?\s*$/s.exec(raw)
  if (!m) throw new Error(`Invalid permission rule: ${raw}`)
  return { raw, tool: m[1], pattern: m[2] === undefined || m[2] === '' ? undefined : m[2] }
}

/** Shell-command pattern: `*` is a wildcard; `git status:*` (Claude-Code style) == `git status*`. */
export function matchCommand(pattern: string, command: string, o: { ignoreCase?: boolean } = {}): boolean {
  const p = pattern.replace(/:\*$/, '*').trim()
  const re = new RegExp('^' + p.split('*').map(escapeRe).join('.*') + '$', o.ignoreCase ? 'si' : 's')
  return re.test(command.trim())
}

const WRAPPERS = new Set(['command', 'exec', 'builtin', 'env', 'nohup', 'time', 'nice'])
/**
 * SA-64: the spellings a deny / ask rule also sees for one bash command: without wrapper words and VAR=value in front
 * (`env X=1 command gh …`), and with a path to the program cut to its name (`/usr/bin/gh …`, `./node_modules/.bin/x`
 * → `gh …`, `x`). Allow rules never use these (they only see the command as written).
 */
export function bashRuleForms(command: string): string[] {
  const words = command.trim().split(/\s+/)
  let i = 0
  while (i < words.length - 1 && (WRAPPERS.has(words[i]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!) || (i > 0 && words[i - 1] === 'env' && /^-/.test(words[i]!)))) i++
  const rest = words.slice(i)
  const head = (rest[0] ?? '').replace(/^["']|["']$/g, '')
  const out = new Set([command.trim(), rest.join(' ')])
  if (head.includes('/') && !head.endsWith('/')) out.add([head.slice(head.lastIndexOf('/') + 1), ...rest.slice(1)].join(' '))
  return [...out].filter(Boolean)
}

function escapeRe(s: string) {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

/** Path pattern, relative to the workspace (or absolute). `src/**` matches all files below src. */
export function matchPath(pattern: string, absFile: string, cwd: string): boolean {
  const rel = path.relative(cwd, absFile).split(path.sep).join('/')
  const isMatch = picomatch(pattern, { dot: true })
  if (path.isAbsolute(pattern)) return isMatch(absFile)
  if (isMatch(rel)) return true
  // a pattern without slash also matches by basename anywhere (like .gitignore)
  if (!pattern.includes('/')) return isMatch(path.basename(absFile))
  return false
}

/** Does a rule's tool name cover this tool? Supports `*` wildcards and server-level `mcp__<server>` rules. */
export function matchToolName(ruleTool: string, tool: string): boolean {
  if (ruleTool === tool) return true
  if (ruleTool.includes('*')) return new RegExp('^' + ruleTool.split('*').map(escapeRe).join('.*') + '$').test(tool)
  return /^mcp__[^_]/.test(ruleTool) && !ruleTool.slice(5).includes('__') && tool.startsWith(ruleTool + '__')
}
