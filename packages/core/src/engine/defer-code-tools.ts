/**
 * BL-309b: rarely used code-intel / LSP tools (~2.5k tok of schema) stay out of the model tool list
 * until the model calls LoadCodeTools. Same progressive-disclosure idea as Skill. Tools stay in the
 * registry so scripted mocks / evals that call them by name still work; only the schema payload shrinks.
 * Off: SessionOptions.deferCodeTools === false, ODE_DEFER_CODE_TOOLS=0, local leanTools, or sub-agents (agentPreamble). Local models use leanTools
 * instead (permanent hide); this path is for cloud coding sessions.
 */
import { z } from 'zod'
import { defineTool, type AgentTool } from '../tools/types'

/** 11 code-nav / LSP tools whose definitions cost ~2.3k tokens together (measured after BL-309a) */
export const DEFERRED_CODE_TOOLS: ReadonlySet<string> = new Set([
  'RepoMap',
  'CodeOutline',
  'CodeSymbol',
  'CodeImpact',
  'CodeCalls',
  'FindReferences',
  'GoToDefinition',
  'TypeInfo',
  'Symbols',
  'RenameSymbol',
  'Diagnostics',
])

export const LOAD_CODE_TOOLS = 'LoadCodeTools'

/** one-line hint per deferred tool (returned by LoadCodeTools; keep short) */
export const DEFERRED_CODE_TOOL_HINTS: Record<string, string> = {
  RepoMap: 'map of the codebase (focus on files/symbols you care about)',
  CodeOutline: "declarations in one source file (cheaper than reading it)",
  CodeSymbol: 'jump to a declaration and show its source',
  CodeImpact: 'dependents and tests to run before changing a symbol/file',
  CodeCalls: 'callers / callees of a function (incl. callbacks and overrides)',
  FindReferences: 'exact usages via the language server',
  GoToDefinition: 'resolve a name at a position (imports, re-exports, libs)',
  TypeInfo: 'inferred type and docs at a position',
  Symbols: 'file symbol tree or project-wide symbol search (LSP)',
  RenameSymbol: 'rename across files safely',
  Diagnostics: 'type/compile errors after edits (before tests)',
}

export function deferCodeToolsEnabled(o: { deferCodeTools?: boolean; local?: boolean; leanTools?: boolean }): boolean {
  if (o.local || o.leanTools) return false
  if (o.deferCodeTools === false) return false
  if (process.env.ODE_DEFER_CODE_TOOLS === '0') return false
  return true
}

export interface DeferCodeTools {
  /** true when this session withholds the deferred set until LoadCodeTools runs */
  on: boolean
  loaded: () => boolean
  /** drop deferred tools from the offered list until loaded; always keep LoadCodeTools when on && !loaded */
  filter: <T extends { name: string }>(tools: T[]) => T[]
  /** the loader tool (register when on); calling it unlocks the set for the rest of the session */
  tool: AgentTool
}

export function createDeferCodeTools(o: {
  enabled: boolean
  /** names present in the registry that we can defer (intersection with DEFERRED_CODE_TOOLS) */
  available: readonly string[]
  /** rebuild the system prompt after unlock so guidelines list the new tools */
  onLoad?: () => void
}): DeferCodeTools {
  const can = o.available.filter((n) => DEFERRED_CODE_TOOLS.has(n))
  const on = o.enabled && can.length > 0
  let loaded = !on
  const tool = defineTool({
    name: LOAD_CODE_TOOLS,
    kind: 'read',
    description:
      'Unlock code-navigation tools (RepoMap, CodeOutline, CodeSymbol, CodeImpact, CodeCalls, FindReferences, GoToDefinition, TypeInfo, Symbols, RenameSymbol, Diagnostics). Call once when Grep/Glob/Read are not enough; they stay available for the rest of this chat.',
    inputSchema: z.object({
      reason: z.string().optional().describe('why you need code-nav tools (optional)'),
    }),
    subject: () => ({ tool: LOAD_CODE_TOOLS, kind: 'read', paths: [] }),
    async execute() {
      const first = !loaded
      loaded = true
      if (first) o.onLoad?.()
      const lines = can.map((n) => `- ${n}: ${DEFERRED_CODE_TOOL_HINTS[n] ?? n}`)
      return {
        output: first
          ? `Code-navigation tools are now available for this chat:\n${lines.join('\n')}\nCall them on the next step. MoveFile was already available.`
          : `Code-navigation tools were already unlocked:\n${lines.join('\n')}`,
      }
    },
  })
  return {
    on,
    loaded: () => loaded,
    filter(tools) {
      if (!on || loaded) return tools.filter((t) => t.name !== LOAD_CODE_TOOLS)
      return tools.filter((t) => !DEFERRED_CODE_TOOLS.has(t.name))
    },
    tool,
  }
}
