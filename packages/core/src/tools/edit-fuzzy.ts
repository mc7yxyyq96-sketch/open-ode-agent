/**
 * Clean-room fallback matchers for `Edit` when exact substring match misses due to minor whitespace,
 * indentation, escaped-sequence, or interior-line drift.
 *
 * Safety invariant: without `replaceAll`, a fallback strategy ONLY applies when it finds a single
 * unambiguous candidate (`count === 1`); multiple matches report `count > 1` so `Edit` refuses safely.
 */

export type EditMatchStrategy = 'exact' | 'trailing-whitespace' | 'line-trimmed' | 'indentation-flexible' | 'escape-normalized' | 'block-anchor'

export interface ResolvedEdit {
  oldString: string
  newString: string
  count: number
  strategy: EditMatchStrategy
}

function countExact(haystack: string, needle: string): number {
  if (!needle) return 0
  let n = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) {
    n++
    i = haystack.indexOf(needle, i + needle.length)
  }
  return n
}

function lineOffsets(lines: readonly string[], eolLen: number): number[] {
  const offs = [0]
  for (let i = 0; i < lines.length - 1; i++) offs.push(offs[i]! + lines[i]!.length + eolLen)
  return offs
}

function splitPreservingEol(s: string): { lines: string[]; eol: '\r\n' | '\n' } {
  const eol: '\r\n' | '\n' = s.includes('\r\n') ? '\r\n' : '\n'
  const norm = eol === '\r\n' ? s.replace(/\r\n/g, '\n') : s
  return { lines: norm.split('\n'), eol }
}

function normalizeNeedleLines(needle: string): string[] {
  const lines = needle.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function sliceSpan(content: string, lines: readonly string[], offs: readonly number[], startLine: number, lineCount: number): string {
  const start = offs[startLine]!
  const endLine = startLine + lineCount - 1
  const end = offs[endLine]! + lines[endLine]!.length
  return content.slice(start, end)
}

function findByLinePredicate(
  content: string,
  needle: string,
  pred: (windowLines: readonly string[], searchLines: readonly string[]) => boolean,
): string[] {
  const { lines, eol } = splitPreservingEol(content)
  const searchLines = normalizeNeedleLines(needle)
  if (!searchLines.length || !searchLines.some((l) => l.trim().length > 0)) return []
  if (searchLines.length > lines.length) return []
  const offs = lineOffsets(lines, eol.length)
  const hits: string[] = []
  for (let i = 0; i <= lines.length - searchLines.length; i++) {
    const win = lines.slice(i, i + searchLines.length)
    if (pred(win, searchLines)) {
      hits.push(sliceSpan(content, lines, offs, i, searchLines.length))
      i += searchLines.length - 1
    }
  }
  return hits
}

function minIndentOf(lines: readonly string[]): string {
  let min: string | undefined
  for (const l of lines) {
    if (!l.trim()) continue
    const indent = /^[\t ]*/.exec(l)?.[0] ?? ''
    if (min === undefined || indent.length < min.length) min = indent
  }
  return min ?? ''
}

function stripCommonIndent(lines: readonly string[]): { stripped: string[]; indent: string } {
  const indent = minIndentOf(lines)
  if (!indent) return { stripped: [...lines], indent: '' }
  return {
    indent,
    stripped: lines.map((l) => (l.trim() ? (l.startsWith(indent) ? l.slice(indent.length) : l.trimStart()) : '')),
  }
}

function reindentReplacement(newStr: string, oldNeedle: string, matchedActual: string, eol: '\r\n' | '\n'): string {
  const oldIndent = minIndentOf(normalizeNeedleLines(oldNeedle))
  const actualIndent = minIndentOf(normalizeNeedleLines(matchedActual))
  if (oldIndent === actualIndent) return eol === '\r\n' ? newStr.replace(/\r?\n/g, '\r\n') : newStr
  const newLines = newStr.replace(/\r\n/g, '\n').split('\n')
  const hadTrailingNewline = oldNeedle.replace(/\r\n/g, '\n').endsWith('\n') && !matchedActual.replace(/\r\n/g, '\n').endsWith('\n')
  if (hadTrailingNewline && newLines.length > 1 && newLines[newLines.length - 1] === '') newLines.pop()
  const adjusted = newLines.map((l) => {
    if (!l.trim()) return ''
    const rest = oldIndent && l.startsWith(oldIndent) ? l.slice(oldIndent.length) : l
    return actualIndent + rest
  })
  return adjusted.join(eol)
}

function unescapeOverEscaped(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = new Int32Array(b.length + 1)
  let curr = new Int32Array(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[b.length]!
}

function blockSimilarity(win: readonly string[], search: readonly string[]): number {
  const innerA = win.slice(1, -1).map((l) => l.trim())
  const innerB = search.slice(1, -1).map((l) => l.trim())
  if (!innerA.length && !innerB.length) return 1
  const textA = innerA.join('\n')
  const textB = innerB.join('\n')
  const maxLen = Math.max(textA.length, textB.length)
  if (maxLen === 0) return 1
  if (maxLen > 4_000) return 0
  return 1 - levenshtein(textA, textB) / maxLen
}

function findBlockAnchorCandidates(content: string, needle: string): string[] {
  const { lines, eol } = splitPreservingEol(content)
  const search = normalizeNeedleLines(needle)
  if (search.length < 3 || search.length > lines.length) return []
  const first = search[0]!.trim()
  const last = search[search.length - 1]!.trim()
  if (!first || !last) return []
  const maxDelta = Math.max(1, Math.floor(search.length * 0.25))
  const offs = lineOffsets(lines, eol.length)
  const candidates: Array<{ span: string; sim: number }> = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() !== first) continue
    const minEnd = Math.max(i + 2, i + search.length - 1 - maxDelta)
    const maxEnd = Math.min(lines.length - 1, i + search.length - 1 + maxDelta)
    for (let j = minEnd; j <= maxEnd; j++) {
      if (lines[j]!.trim() !== last) continue
      const sim = blockSimilarity(lines.slice(i, j + 1), search)
      if (sim >= 0.65) candidates.push({ span: sliceSpan(content, lines, offs, i, j - i + 1), sim })
      break
    }
  }
  return candidates.map((c) => c.span)
}

export function resolveEditMatch(
  content: string,
  exactOld: string,
  exactNew: string,
  rawOld: string,
  rawNew: string,
): ResolvedEdit {
  const exactCount = countExact(content, exactOld)
  if (exactCount > 0) return { oldString: exactOld, newString: exactNew, count: exactCount, strategy: 'exact' }

  const eol: '\r\n' | '\n' = content.includes('\r\n') ? '\r\n' : '\n'
  const adaptReplacement = (matched: string, replacement: string) => {
    let next = eol === '\r\n' ? replacement.replace(/\r?\n/g, '\r\n') : replacement
    if (rawOld.replace(/\r\n/g, '\n').endsWith('\n') && !matched.endsWith('\n') && next.endsWith(eol)) {
      next = next.slice(0, -eol.length)
    }
    return next
  }

  const trailingHits = findByLinePredicate(content, exactOld, (w, s) => w.every((l, idx) => l.trimEnd() === s[idx]!.trimEnd()))
  if (trailingHits.length > 0) {
    const uniq = new Set(trailingHits)
    return {
      oldString: trailingHits[0]!,
      newString: adaptReplacement(trailingHits[0]!, exactNew),
      count: uniq.size === 1 ? countExact(content, trailingHits[0]!) : trailingHits.length,
      strategy: 'trailing-whitespace',
    }
  }

  const searchStripped = stripCommonIndent(normalizeNeedleLines(exactOld))
  const indentHits = findByLinePredicate(content, exactOld, (w) => {
    const ws = stripCommonIndent(w)
    return ws.stripped.every((l, idx) => l.trimEnd() === searchStripped.stripped[idx]!.trimEnd())
  })
  if (indentHits.length > 0) {
    const uniq = new Set(indentHits)
    return {
      oldString: indentHits[0]!,
      newString: reindentReplacement(rawNew, rawOld, indentHits[0]!, eol),
      count: uniq.size === 1 ? countExact(content, indentHits[0]!) : indentHits.length,
      strategy: 'indentation-flexible',
    }
  }

  const trimmedHits = findByLinePredicate(content, exactOld, (w, s) => w.every((l, idx) => l.trim() === s[idx]!.trim()))
  if (trimmedHits.length > 0) {
    const uniq = new Set(trimmedHits)
    return {
      oldString: trimmedHits[0]!,
      newString: reindentReplacement(rawNew, rawOld, trimmedHits[0]!, eol),
      count: uniq.size === 1 ? countExact(content, trimmedHits[0]!) : trimmedHits.length,
      strategy: 'line-trimmed',
    }
  }

  if (/\\[ntr"']/.test(rawOld)) {
    const unOld = unescapeOverEscaped(rawOld)
    const unNew = unescapeOverEscaped(rawNew)
    const unOldEol = eol === '\r\n' ? unOld.replace(/\r?\n/g, '\r\n') : unOld
    const unCount = countExact(content, unOldEol)
    if (unCount > 0) {
      return {
        oldString: unOldEol,
        newString: eol === '\r\n' ? unNew.replace(/\r?\n/g, '\r\n') : unNew,
        count: unCount,
        strategy: 'escape-normalized',
      }
    }
  }

  const anchorHits = findBlockAnchorCandidates(content, exactOld)
  if (anchorHits.length > 0) {
    const uniq = new Set(anchorHits)
    return {
      oldString: anchorHits[0]!,
      newString: reindentReplacement(rawNew, rawOld, anchorHits[0]!, eol),
      count: uniq.size === 1 ? countExact(content, anchorHits[0]!) : anchorHits.length,
      strategy: 'block-anchor',
    }
  }

  return { oldString: exactOld, newString: exactNew, count: 0, strategy: 'exact' }
}
