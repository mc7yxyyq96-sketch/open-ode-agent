import { todoSnapshot } from '@ode/core/todo-history'
import type { ChatItem, ToolItem } from '@ode/client'

export type FoldMotion = 'idle' | 'working' | 'thinking' | 'reading' | 'searching' | 'editing' | 'terminal' | 'writing' | 'waiting' | 'delivered' | 'paused'

/** Use exact tool names and live state. A prompt about writing code isn't a code edit. */
export function foldMotion(items: readonly ChatItem[], busy: boolean, tool?: ToolItem): FoldMotion {
  if (tool?.status === 'awaiting') return 'waiting'
  if (!busy) return 'idle'
  if (tool?.status === 'running') {
    switch (tool.name) {
      case 'Read': case 'AnalyzeTable': case 'BrowserOpen': case 'BrowserFollow': case 'BrowserInspect': case 'WebFetch': case 'PageRead': case 'CodeOutline': case 'RepoMap': return 'reading'
      case 'Grep': case 'Glob': case 'LS': case 'WebSearch': case 'PageFind': case 'FindReferences': case 'GoToDefinition':
      case 'CodeSymbol': case 'CodeImpact': case 'CodeCalls': case 'Symbols': return 'searching'
      case 'OfficeExport': case 'OfficePDF': case 'OfficeSlides': case 'OfficeGraphic': return 'writing'
      case 'Edit': case 'Write': case 'RenameSymbol': case 'MoveFile': return 'editing'
      case 'Bash': case 'BashOutput': case 'KillBash': case 'ExternalAgent': return 'terminal'
      default: return 'working'
    }
  }
  const item = items.at(-1)
  if (item?.kind === 'assistant' && item.streaming) return 'writing'
  if (item?.kind === 'reasoning' && item.streaming) return 'thinking'
  return 'working'
}

/** Called only on a live, successful done event. Don't deliver old, empty or failed work. */
export function hasFoldReply(items: readonly ChatItem[]): boolean {
  let reply = false, checkedPlan = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steered) return reply && !item.blocked
    if (item.kind === 'auto-continue') return reply && !item.skipped
    if (item.kind === 'assistant' && !item.streaming && item.text.trim()) reply = true
    if (item.kind === 'tool' && (!reply || item.status !== 'done' || item.isError)) return false
    if (!checkedPlan && item.kind === 'tool' && item.name === 'TodoWrite') {
      checkedPlan = true
      const tasks = todoSnapshot(item.input)
      if (!tasks || tasks.some((task) => task.status !== 'completed')) return false
    }
    if (item.kind === 'error' || item.kind === 'loop' && item.action === 'stopped') return false
    if (item.kind === 'retry' && item.state !== 'recovered') return false
    if (item.kind === 'notice' && item.resume) return false
  }
  return false
}
