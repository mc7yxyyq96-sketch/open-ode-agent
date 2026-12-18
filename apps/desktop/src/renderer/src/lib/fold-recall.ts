import type { ToolItem } from '@ode/client'
import { displayResult } from './fold-canvas'
import { previewCalculation, restricted } from './fold-inspector'
import { maskOutput } from './mask'

const readable = new Set(['Read', 'WebFetch', 'PageRead', 'PageFind', 'AnalyzeTable', 'BrowserInspect', 'BrowserOpen', 'BrowserFollow'])

// Project the same text as the open inspector. Never index raw browser responses,
// tool arguments, private steps or other agents.
export function recallEntries(calls: ToolItem[]) {
  return calls.flatMap((call, i) => {
    if (call.status !== 'done' || call.isError || restricted(call) || !readable.has(call.name)) return []
    const table = previewCalculation(call)
    const text = [displayResult(call), ...(table ? [table.columns, ...table.values].map(row => maskOutput(row.join(' · '))) : [])]
      .join('\n').trim()
    return text ? [{ call, number: i + 1, text }] : []
  })
}

export function recallMatches(entries: ReturnType<typeof recallEntries>, query: string) {
  const term = query.trim()
  if (!term) return []
  const number = /^#(\d+)$/.exec(term)
  const literal = new RegExp(term.replace(/[.*+?$^{}()|[\]\\]/g, '\\$&'), 'iu')
  return entries.flatMap(({ call, number: n, text }) => {
    const index = number ? (n === Number(number[1]) ? 0 : -1) : text.search(literal)
    if (index < 0) return []
    const start = Math.max(0, index - 24), end = index + term.length + 50
    return [{ call, number: n, snippet: (start ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '') }]
  })
}
