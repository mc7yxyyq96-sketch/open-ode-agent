import type { AgentTool } from '../tools/types'
import { createWorkTable, type Query, type TableReceipt } from '../tools/work-table'
import type { WorkSourceTracker } from '../tools/work-read'

/** A failed aggregate reached the parser after a permitted local read. Only
 * column names may change. The new agent gets no general file access. */
export type ColumnQuery = Query & { operation: NonNullable<Query['operation']> }

function sameShape(a: ColumnQuery, b: Query) {
  return a.file_path === b.file_path && a.sheet === b.sheet && a.operation === b.operation &&
    !!a.value === !!b.value && !!a.groupBy === !!b.groupBy &&
    a.filter?.op === b.filter?.op && a.filter?.value === b.filter?.value &&
    a.sort === b.sort && a.limit === b.limit
}

export function trackColumns(accept: (r: TableReceipt) => void, track: WorkSourceTracker, retry?: ColumnQuery) {
  let unresolved: ColumnQuery | undefined
  let ambiguous = false
  let completed = 0
  const raw = createWorkTable(accept, track, input => {
    if (unresolved) ambiguous = true
    if (input.operation) unresolved = { ...input, operation: input.operation }
  })
  let columns: string[] | undefined
  const fixed = (old?: string, key?: string) => old === undefined ||
    (!!key && !!columns?.includes(key) && (!columns.includes(old) || key === old))
  const problem = (output: string) => ({ isError: true, output })
  const tool: AgentTool = {
    ...raw,
    async execute(input: Query, ctx) {
      if (retry) {
        if (input.file_path !== retry.file_path || input.sheet !== retry.sheet || completed)
          return problem('Only the original sheet and a single corrected calculation are available.')
        if (!input.operation) {
          // A one-row read via the existing permission and freshness checks.
          // Expose only column names. Never include this probe in the report.
          let header: TableReceipt | undefined
          const preview = createWorkTable(r => { header = r }, track)
          const result = await preview.execute({ file_path: retry.file_path, sheet: retry.sheet, limit: 1 }, ctx)
          if (result.isError || !header) return problem('Cannot inspect the original header.')
          columns = header.columns
          return { output: JSON.stringify({ columns }) }
        }
        if (!columns || !sameShape(retry, input) || !fixed(retry.value, input.value) ||
            !fixed(retry.groupBy, input.groupBy) || !fixed(retry.filter?.column, input.filter?.column))
          return problem('Inspect the header first. Replace only unknown columns in the original calculation.')
      }
      const result = await raw.execute(input, ctx)
      if (!result.isError && input.operation) {
        completed++
        if (unresolved && sameShape(unresolved, input)) unresolved = undefined
      }
      return result
    },
  }
  return {
    tool, unresolved: () => !!unresolved,
    retryable: () => !completed && !ambiguous && !retry ? unresolved : undefined,
  }
}
