/**
 * BL-217: test a tool call that isn't a shell command against the permission rules — a file edit or read
 * (`Edit(src/app.ts)`, `Read(.env)`), a web page (`WebFetch(https://example.com/a)` or just the address) or an MCP
 * tool (`mcp__github__create_issue`). Nothing is run. `parseCallCheck` reads what the user typed; the engine's
 * `explainCall` says which rule decides it.
 */

/** tools that change files (an `Edit(...)` rule covers all of them) */
export const EDIT_PATH_TOOLS = ['Edit', 'Write', 'ApplyPatch', 'RenameSymbol', 'MoveFile']
/** tools that read files (a `Read(...)` rule covers all of them) */
export const READ_PATH_TOOLS = ['Read', 'Glob', 'Grep', 'RepoMap', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'Diagnostics', 'FindReferences', 'GoToDefinition', 'TypeInfo', 'Symbols']
/** read tools whose path is optional (they default to the project folder) */
const PATH_OPTIONAL = new Set(['Glob', 'Grep', 'RepoMap', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'Diagnostics'])
/** tools without a path or site: what kind of call they are */
const PLAIN_TOOLS: Record<string, 'read' | 'edit' | 'exec'> = {
  WebSearch: 'read',
}

export type CallTarget = 'path' | 'site' | 'none'

export interface CallTool {
  /** the tool's name as the agent calls it */
  tool: string
  kind: 'read' | 'edit' | 'exec'
  target: CallTarget
  /** the target can be left out (read tools that default to the project folder) */
  optional?: boolean
  /** false: not a tool Ode Agent knows (a plugin's or a typo); checked as a call with no target */
  known: boolean
}

const KNOWN: CallTool[] = [
  ...EDIT_PATH_TOOLS.map((tool): CallTool => ({ tool, kind: 'edit', target: 'path', known: true })),
  ...READ_PATH_TOOLS.map((tool): CallTool => ({ tool, kind: 'read', target: 'path', known: true, ...(PATH_OPTIONAL.has(tool) ? { optional: true } : {}) })),
  { tool: 'WebFetch', kind: 'exec', target: 'site', known: true },
  ...Object.entries(PLAIN_TOOLS).map(([tool, kind]): CallTool => ({ tool, kind, target: 'none', known: true })),
]

/** what kind of call a tool name is; MCP tools (`mcp__server__tool`) run something elsewhere, like a command */
export function callTool(name: string): CallTool {
  const k = KNOWN.find((t) => t.tool === name) ?? KNOWN.find((t) => t.tool.toLowerCase() === name.toLowerCase())
  if (k) return k
  if (/^mcp__[^_]/.test(name)) return { tool: name, kind: 'exec', target: 'none', known: true }
  return { tool: name, kind: 'exec', target: 'none', known: false }
}

/** names of tools the test box understands, for hints and completion */
export const CALL_CHECK_TOOLS = KNOWN.map((t) => t.tool)

/**
 * Read a typed check: `Edit(src/app.ts)`, `read(.env)`, `WebFetch(https://x.dev/a)`, a bare `https://…` address,
 * `mcp__github__create_issue` or a bare known tool name (`WebSearch`). `Bash(git push)` comes back as tool Bash
 * with the command as target. Anything else is a shell command (undefined).
 */
export function parseCallCheck(text: string): { tool: string; target?: string } | undefined {
  const s = text.trim()
  if (!s) return undefined
  if (/^https?:\/\/[^\s]+$/i.test(s)) return { tool: 'WebFetch', target: s }
  const mcp = /^(mcp__[A-Za-z0-9_-]+)\s*(?:\(([\s\S]*)\))?$/.exec(s)
  if (mcp) return { tool: mcp[1]!, ...(mcp[2]?.trim() ? { target: mcp[2].trim() } : {}) }
  const call = /^([A-Za-z][A-Za-z0-9_]*)\(([\s\S]*)\)$/.exec(s)
  if (call) {
    const name = call[1]!
    const target = unquote(call[2]!.trim())
    if (name.toLowerCase() === 'bash') return { tool: 'Bash', target }
    const t = KNOWN.find((k) => k.tool.toLowerCase() === name.toLowerCase())
    if (t) return { tool: t.tool, ...(target ? { target } : {}) }
    return undefined
  }
  // a bare tool name with no target (WebSearch…) — exact spelling only, so shell commands stay commands
  const bare = KNOWN.find((k) => k.tool === s && (k.target === 'none' || k.optional))
  if (bare) return { tool: bare.tool }
  return undefined
}

function unquote(s: string): string {
  const m = /^(["'`])([\s\S]*)\1$/.exec(s)
  return m ? m[2]! : s
}

/** the site of a web address (`https://www.example.com/a` → example.com), or a bare host as typed */
export function siteOf(target: string): string | undefined {
  const t = target.trim()
  try {
    const h = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return h.replace(/^www\./, '') || undefined
  } catch {
    return undefined
  }
}
