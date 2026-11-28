// memory export / import wire types (split out of protocol-memory.ts, which is at its size cap; re-exported there)
import type { ProfileImportResult } from '@ode/core'
import type { MemoryEntry } from './protocol-memory'

/** GET /api/memory/export?format=md */
export interface MemoryMarkdownExport {
  markdown: string
  count: number
  /** the Markdown also carries your profile */
  profile?: boolean
}

/** POST /api/memory/import — an Open Ode Agent export, a JSON list, or Markdown/plain notes (one memory per bullet/line) */
export interface MemoryImportBody {
  text: string
  /** force every memory to one scope (project uses cwd) */
  scope?: 'user' | 'project'
  /** absolute folder for project memories */
  cwd?: string
  /** only say what would happen */
  dryRun?: boolean
  /** a profile in the file: merge into yours (default), replace yours, or leave yours alone */
  profile?: 'merge' | 'replace' | 'skip'
}

export interface MemoryImportResponse {
  format: 'ode-agent' | 'json-list' | 'text'
  dryRun: boolean
  found: number
  added: MemoryEntry[]
  duplicates: Array<{ text: string; at: number }>
  skipped: Array<{ text: string; at: number; code: 'empty' | 'too-long' | 'secret' | 'no-folder' | 'full' | 'bad-entry'; reason: string }>
  candidatesIgnored: number
  total: number
  max: number
  /** only when the file carries a profile document */
  profile?: ProfileImportResult
}
