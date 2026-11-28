/** A user message split into plain text and `@path` file/folder mentions (as inserted by the `@` picker). */
export type MessagePart = { kind: 'text'; text: string } | { kind: 'mention'; path: string; dir: boolean }

// `@` at the start or after whitespace/opening punctuation, then a path-ish token. Trailing sentence punctuation is not part of it.
const RE = /(^|[\s(\[{"'“‘])@((?:[\p{L}\p{N}_.\-~]+\/)*[\p{L}\p{N}_.\-~]*[\p{L}\p{N}_~/])/gu

/**
 * Split text into parts. A token counts as a mention only when it looks like a path (has `/` or a `.ext`), so
 * `@alice` and `user@example.com` stay plain text.
 */
export function splitMentions(text: string): MessagePart[] {
  const out: MessagePart[] = []
  let last = 0
  for (const m of text.matchAll(RE)) {
    let p = m[2]!
    // drop a trailing "." / ".." that ends a sentence ("see @src/a.ts.")
    p = p.replace(/\.+$/, '')
    const looksLikePath = p.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(p)
    if (!looksLikePath || p === '/') continue
    const at = m.index! + m[1]!.length
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) })
    out.push({ kind: 'mention', path: p, dir: p.endsWith('/') })
    last = at + 1 + p.length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

/** Label for a chip: the basename (folders keep a trailing `/`). */
export function mentionLabel(path: string): string {
  const dir = path.endsWith('/')
  const parts = path.replace(/\/+$/, '').split('/')
  return (parts[parts.length - 1] || path) + (dir ? '/' : '')
}
