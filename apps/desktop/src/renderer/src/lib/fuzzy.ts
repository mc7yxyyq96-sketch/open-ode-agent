/**
 * Subsequence fuzzy match. Returns null when `q` is not a subsequence of `text`, otherwise a score
 * (higher is better) and the matched character indexes. Rewards matches at word starts, runs of
 * consecutive characters and an early first match.
 */
export function fuzzy(q: string, text: string): { score: number; hits: number[] } | null {
  const query = q.toLowerCase().replace(/\s+/g, '')
  if (!query) return { score: 0, hits: [] }
  const t = text.toLowerCase()
  const hits: number[] = []
  let score = 0
  let ti = 0
  let prev = -2
  for (const ch of query) {
    const i = t.indexOf(ch, ti)
    if (i < 0) return null
    const boundary = i === 0 || /[\s/_\-.›:]/.test(t[i - 1]!) || (text[i] !== t[i] && text[i - 1] === t[i - 1])
    score += 1 + (boundary ? 6 : 0) + (i === prev + 1 ? 4 : 0)
    hits.push(i)
    prev = i
    ti = i + 1
  }
  score -= hits[0]! * 0.2 + (text.length - query.length) * 0.02
  if (t.startsWith(query)) score += 10
  return { score, hits }
}

export interface Rankable {
  id: string
  label: string
  keywords?: string
}

/** Filter and sort items by fuzzy score; with an empty query, recent ids come first. */
export function rank<T extends Rankable>(items: T[], q: string, recent: string[] = []): T[] {
  const r = (id: string) => {
    const i = recent.indexOf(id)
    return i < 0 ? 0 : 50 - i
  }
  if (!q.trim()) return [...items].sort((a, b) => r(b.id) - r(a.id))
  return items
    .map((x) => {
      const a = fuzzy(q, x.label)
      const b = x.keywords ? fuzzy(q, x.keywords) : null
      const s = Math.max(a?.score ?? -Infinity, (b?.score ?? -Infinity) - 3)
      return { x, s: s === -Infinity ? null : s + r(x.id) * 0.1 }
    })
    .filter((m) => m.s !== null)
    .sort((a, b) => b.s! - a.s!)
    .map((m) => m.x)
}
