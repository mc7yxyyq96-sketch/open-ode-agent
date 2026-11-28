/**
 * BL-115a: word matching for memories (Recall ranking, suggestion dedupe). Latin words (lowercased, simple plural
 * stripping, stop words dropped) plus CJK character bigrams, so Chinese text matches without a segmenter.
 */
const STOP = new Set(
  'a an the and or but of to in on at for with by from as is are was were be been it its this that these those i me my we our you your he she they them do does did not no yes so if then than too very can could should would will just also please always never use using about into over under up down out more most some any all each every one two my mine'.split(
    ' ',
  ),
)
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

/** match tokens for `text` (a bag: duplicates removed) */
export function memoryTokens(text: string): string[] {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const w of lower.match(/[a-z0-9][a-z0-9+#._-]*/g) ?? []) {
    const word = w.replace(/[._-]+$/, '')
    if (word.length < 2 || STOP.has(word)) continue
    out.add(word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word)
  }
  // CJK runs → bigrams (a lone character counts as itself)
  for (const run of lower.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) ?? []) {
    if (run.length === 1) out.add(run)
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2))
  }
  return [...out]
}

export const memoryHasCjk = (s: string) => CJK.test(s)

/** Jaccard similarity of two texts' tokens (0..1) */
export function memorySimilarity(a: string, b: string): number {
  const x = new Set(memoryTokens(a))
  const y = new Set(memoryTokens(b))
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0
  let both = 0
  for (const t of x) if (y.has(t)) both++
  return both / (x.size + y.size - both)
}

/** the key a rejected suggestion is remembered by */
export const memoryTextKey = (text: string) => memoryTokens(text).sort().join(' ') || text.trim().toLowerCase()
