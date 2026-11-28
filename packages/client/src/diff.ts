export type DiffLine = { n: string; sign: ' ' | '-' | '+' | '…'; text: string }

/**
 * Parse the core's simpleDiff format: `${n.padStart(4)} ${sign} text`.
 * Returns the file label (first non-diff line) and the parsed lines.
 */
export function parseDiff(preview: string): { file?: string; lines: DiffLine[] } {
  const out: DiffLine[] = []
  let file: string | undefined
  for (const raw of preview.split('\n')) {
    const m = /^( *\d+| {4}) ([ +-]) ?(.*)$/.exec(raw)
    if (m) out.push({ n: m[1]!.trim(), sign: m[2] as DiffLine['sign'], text: m[3]! })
    else if (/^\s*(…|\.\.\.)/.test(raw)) out.push({ n: '', sign: '…', text: raw.trim() })
    else if (!file && !out.length && raw.trim()) file = raw.trim()
    else if (raw.trim()) out.push({ n: '', sign: ' ', text: raw })
  }
  return { file, lines: out }
}

/**
 * Parse a `git diff` unified diff into diff lines: `+`/context rows carry the new line number, `-` rows
 * the old one, and each hunk after the first (or one not starting at line 1) opens with a `…` gap row
 * that names the hunk's context (the enclosing function git found, if any).
 */
export function parseUnifiedDiff(text: string): DiffLine[] {
  const out: DiffLine[] = []
  let oldN = 0
  let newN = 0
  let inHunk = false
  for (const raw of text.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw)
    if (h) {
      oldN = Number(h[1])
      newN = Number(h[2])
      inHunk = true
      if (out.length || newN > 1 || oldN > 1) out.push({ n: '', sign: '…', text: h[3]?.trim() ? `@@ ${h[3].trim()}` : '…' })
      continue
    }
    if (!inHunk) continue
    if (raw.startsWith('diff --git ')) {
      inHunk = false
      continue
    }
    const c = raw[0]
    if (c === '+') out.push({ n: String(newN++), sign: '+', text: raw.slice(1) })
    else if (c === '-') out.push({ n: String(oldN++), sign: '-', text: raw.slice(1) })
    else if (c === ' ') (out.push({ n: String(newN), sign: ' ', text: raw.slice(1) }), oldN++, newN++)
    // "\ No newline at end of file" and the trailing empty split are skipped
  }
  return out
}
