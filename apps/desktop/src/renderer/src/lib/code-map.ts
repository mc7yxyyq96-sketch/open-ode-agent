/**
 * BL-MODE-6: the code map (RepoMap index) of a coding chat's project is loaded in the background as soon as the chat
 * opens, so the first RepoMap / CodeOutline call is fast. These pure helpers turn the server's answers into the
 * small "Code map" part of the coding status line.
 */
export type CodeMapView = { state: 'loading' } | { state: 'ready'; files: number }

interface WarmLike {
  state: 'started' | 'running' | 'ready' | 'off' | 'skipped'
  files?: number
}
interface StatusLike {
  memory: { loaded: boolean; files: number }
  warming?: boolean
  rebuilding?: boolean
}

/** After `POST /api/code-index/warm`: show it, keep asking (`poll`), or show nothing (warm-up off / home folder). */
export function viewFromWarm(w: WarmLike): CodeMapView | 'poll' | undefined {
  if (w.state === 'ready') return { state: 'ready', files: w.files ?? 0 }
  if (w.state === 'started' || w.state === 'running') return 'poll'
  return undefined
}

/** From `GET /api/code-index`: loading while a build runs, ready once held; nothing when a warm-up failed. */
export function viewFromStatus(s: StatusLike): CodeMapView | undefined {
  if (s.warming || s.rebuilding) return { state: 'loading' }
  return s.memory.loaded ? { state: 'ready', files: s.memory.files } : undefined
}
