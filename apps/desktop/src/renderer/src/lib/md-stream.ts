/**
 * Streaming Markdown tail guard. While an answer streams, the text is cut at arbitrary points; a GFM table
 * whose header row has arrived but whose delimiter row has not renders as a paragraph ("| a | b |"), then
 * flips into a table one chunk later, and a half-typed row grows cell by cell. Holding back the unfinished
 * part of a trailing table until its line ends keeps the table steady: it appears once, with whole rows.
 * Pure, so it is unit-tested without a DOM.
 */

const ROW = /^ {0,3}\|/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/** the part of a streaming answer that is safe to paint now (a prefix of `src`) */
export function holdStreamingTail(src: string): string {
  if (!src.includes('|')) return src
  const lines = src.split('\n')
  const tail = lines[lines.length - 1]!
  const done = lines.slice(0, -1)
  // inside an open code fence nothing is a table
  let fence: string | null = null
  for (const l of lines) {
    const m = FENCE.exec(l)
    if (!m) continue
    if (!fence) fence = m[1]![0]!
    else if (m[1]![0] === fence) fence = null
  }
  if (fence) return src
  let k = done.length
  while (k > 0 && ROW.test(done[k - 1]!)) k--
  const run = done.slice(k)
  const join = (n: number) => (n ? `${done.slice(0, n).join('\n')}\n` : '')
  // a header row alone (its delimiter row not here yet) waits; rows after it only wait for their own line end
  if (tail && ROW.test(tail)) return run.length === 1 ? join(k) : join(done.length)
  if (!tail && run.length === 1) return join(k)
  return src
}
