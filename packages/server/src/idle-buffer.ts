// BL-303c: the server soak found that an idle chat keeps its last turn's replay buffer whole: one big Write (2 MB of
// file content in the tool.call input) stays in memory twice (history + buffer) for every open chat until its next
// turn. The buffer only serves a client that reconnects with `since` (phone EventSource blip); it reloads the full
// chat from GET anyway. When a turn ends we shorten huge string fields in buffered tool.call inputs (head kept + a
// note), so replay still shows which tool ran with what, without holding megabytes per idle chat.
// permission.request events are never touched (a helper's open approval must replay intact).
import type { WireEvent } from './protocol'

/** a string field longer than this is shortened in the idle buffer */
export const IDLE_FIELD_MAX = 16_000
const HEAD = 4_000

function shorten(v: unknown, depth: number): { v: unknown; cut: boolean } {
  if (typeof v === 'string') {
    if (v.length <= IDLE_FIELD_MAX) return { v, cut: false }
    return { v: `${v.slice(0, HEAD)}\n… [${v.length - HEAD} more characters not kept for replay; the full chat has them]`, cut: true }
  }
  if (depth <= 0 || !v || typeof v !== 'object') return { v, cut: false }
  let cut = false
  if (Array.isArray(v)) {
    const out = v.map((x) => {
      const r = shorten(x, depth - 1)
      cut ||= r.cut
      return r.v
    })
    return cut ? { v: out, cut } : { v, cut: false }
  }
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    const r = shorten(x, depth - 1)
    cut ||= r.cut
    out[k] = r.v
  }
  return cut ? { v: out, cut } : { v, cut: false }
}

/** returns the buffer with huge tool.call inputs shortened (same array when nothing was too big) */
export function trimIdleBuffer(buffer: WireEvent[]): WireEvent[] {
  let changed = false
  const out = buffer.map((e) => {
    if (e.type !== 'tool.call' || !(e as any).input) return e
    const r = shorten((e as any).input, 5)
    if (!r.cut) return e
    changed = true
    return { ...e, input: r.v } as WireEvent
  })
  return changed ? out : buffer
}
