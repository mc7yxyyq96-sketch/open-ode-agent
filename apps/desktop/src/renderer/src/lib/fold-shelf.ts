import type { GitFile, GitStatus, SessionSummary } from '@ode/server'
import { samePath } from './paths'
import { SECTION_ORDER, type GitSection } from './git'

/** Do not surface chat titles from a different project (including another worktree). */
export function recentInFolder(sessions: SessionSummary[], cwd?: string, current?: string) {
  const priority = (s: SessionSummary) => s.attention ? 3 : s.busy ? 2 : s.pinnedAt ? 1 : 0
  return sessions
    .filter((s) => s.id !== current && !s.archivedAt && !s.parentId && (!cwd || samePath(s.cwd, cwd)))
    .sort((a, b) => priority(b) - priority(a) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 20)
}

export type ShelfChange = { file: GitFile; section: GitSection; mixed: boolean }

/** A file may be staged AND modified. Neither partial delta describes the combined diff. */
export function shelfChanges(git?: GitStatus | null): ShelfChange[] {
  const paths = new Map<string, ShelfChange>()
  if (git) {
    for (const section of SECTION_ORDER) {
      for (const file of git[section]) {
        const entry = paths.get(file.path)
        if (entry) entry.mixed = true
        else paths.set(file.path, { section, file, mixed: false })
      }
    }
  }
  return [...paths.values()]
}
