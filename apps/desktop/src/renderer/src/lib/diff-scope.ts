/**
 * BL-103c: which class / function / test block a diff row belongs to, so a long diff can keep the
 * enclosing declarations pinned at the top ("sticky scope header") while you scroll through it.
 *
 * Language-agnostic heuristics: a line that looks like a declaration opens a scope; indentation
 * closes it. The new side (context + added lines) and the old side (context + removed lines) are
 * walked separately, so a removed row shows the scope it had before the change. A git hunk header
 * gap (`@@ function foo()`) seeds the scope when its declaration is outside the diff. Pure functions.
 */

export type ScopeKind = 'class' | 'function' | 'block'
/** One open declaration. `row` is its index in the diff lines; `header`: it comes from a git hunk header gap row. */
export type Scope = { row: number; text: string; name: string; kind: ScopeKind; indent: number; header?: boolean }

type Line = { sign: string; text: string }

const KEYWORDS = new Set(
  'if for while switch catch return else do with elif except try finally new await typeof sizeof throw yield case foreach using lock match when loop unless until delete void import from'.split(' '),
)

/** Leading-whitespace width (tab = 4). */
export function indentOf(text: string): number {
  let w = 0
  for (const c of text) {
    if (c === ' ') w++
    else if (c === '\t') w += 4
    else break
  }
  return w
}

const CLASS_RE =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:(?:abstract|public|private|protected|internal|static|final|sealed|partial|data|open|pub(?:\([^)]*\))?|unsafe)\s+)*(class|interface|enum|struct|trait|module|namespace|object|record|impl|protocol|extension|union)\b\s*(?:<[^>]*>\s*)?([\w$]+(?:(?:\.|::)[\w$]+)*)?/
const GO_TYPE_RE = /^type\s+(\w+)(?:\[[^\]]*\])?\s+(struct|interface)\b/
const FUNCTION_RE = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([\w$]*)\s*[(<]/
const DEF_RE = /^(?:async\s+)?def\s+(?:self\.)?([\w.?!=]+)/
const GO_FUNC_RE = /^func\s+(?:\([^)]*\)\s*)?(\w+)/
const RUST_FN_RE = /^(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+(\w+)/
const FUN_RE = /^(?:(?:public|private|internal|protected|override|open|suspend|static|inline|operator|infix|tailrec|mutating|final|class)\s+)*(?:fun|func)\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([\w]+)/
const ARROW_RE = /^(?:export\s+)?(?:(?:const|let|var)\s+)([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/
const FIELD_ARROW_RE = /^(?:(?:public|private|protected|static|readonly|override)\s+)*#?([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>/
const PROP_FN_RE = /^['"]?([\w$]+)['"]?\s*:\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>)/
const TEST_RE = /^(describe|it|test|context|suite|bench)(?:\.\w+(?:\([^)]*\))?)?\(\s*(['"`])(.*?)\2/
const METHOD_RE =
  /^(?:(?:public|private|protected|internal|static|async|override|readonly|abstract|get|set|final|virtual|inline|synchronized|export|default|extern|unsafe|constexpr|explicit)\s+)*(?:[\w$<>[\],.*&:?]+\s+)*?[*&]?#?((?:[\w$]+::)*[\w$~]+)\s*(?:<[^>]*>)?\s*\(.*\)\s*(?::\s*[^{=;]+|const|throws\s+[\w., ]+|noexcept|->\s*[^{;]+|where\s+[^{;]+)?\s*\{\s*$/

/** The declaration a line opens, if it looks like one. */
export function scopeDecl(text: string): { name: string; kind: ScopeKind } | undefined {
  const t = text.trim()
  if (!t || t.length > 400) return undefined
  if (/^(\/\/|\/\*|\*|#(?!\[)|--|;|<!--)/.test(t)) return undefined
  let m: RegExpExecArray | null
  if ((m = TEST_RE.exec(t))) return { name: `${m[1]}(${m[2]}${m[3]}${m[2]})`, kind: 'block' }
  if ((m = GO_TYPE_RE.exec(t))) return { name: m[1]!, kind: 'class' }
  if ((m = FUNCTION_RE.exec(t))) return { name: m[1] || 'function', kind: 'function' }
  if ((m = CLASS_RE.exec(t))) {
    // `type Foo = { … }`-like or plain words ("object" as a variable) don't count; require a name or an impl block
    if (!m[2] && m[1] !== 'impl') return undefined
    if (/[;,]\s*$/.test(t) || /^\w+\s*[=(]/.test(t.slice(t.indexOf(m[1]!)))) return undefined
    return { name: m[2] ?? m[1]!, kind: 'class' }
  }
  if ((m = DEF_RE.exec(t))) return { name: m[1]!, kind: 'function' }
  if ((m = GO_FUNC_RE.exec(t))) return { name: m[1]!, kind: 'function' }
  if ((m = RUST_FN_RE.exec(t))) return { name: m[1]!, kind: 'function' }
  if ((m = FUN_RE.exec(t))) return { name: m[1]!, kind: 'function' }
  if ((m = ARROW_RE.exec(t))) return { name: m[1]!, kind: 'function' }
  if ((m = FIELD_ARROW_RE.exec(t)) && !KEYWORDS.has(m[1]!)) return { name: m[1]!, kind: 'function' }
  if ((m = PROP_FN_RE.exec(t)) && !KEYWORDS.has(m[1]!)) return { name: m[1]!, kind: 'function' }
  if ((m = METHOD_RE.exec(t)) && !KEYWORDS.has(m[1]!) && !/^(?:return|throw|await|new|else|case)\b/.test(t) && !/^[\w$.]+\s*=[^=>]/.test(t)) {
    // `foo(bar) {` but not a call like `items.forEach(x => {` (dot before the name) or `} else if (…) {`
    const before = t.slice(0, t.indexOf(m[1]!))
    if (/[.}]\s*$/.test(before) || before.includes('=')) return undefined
    return { name: m[1]!, kind: 'function' }
  }
  return undefined
}

/** A git hunk-header gap row (`@@ function foo()`) → the header text. */
export const hunkHeader = (l: Line): string | undefined => (l.sign === '…' && l.text.startsWith('@@ ') ? l.text.slice(3).trim() || undefined : undefined)

const isContinuation = (t: string) => /^[)\]]/.test(t) || /^(?:\.\w|&&|\|\||\?\s|:\s)/.test(t)
const isCloser = (t: string) => /^(?:[}\])]+[;,)]*|end|fi|done|esac)$/.test(t)

/**
 * The open scopes (outermost first) at every line. Arrays are shared between neighbouring lines that
 * have the same chain, so this is cheap for 20k-line diffs.
 */
export function lineScopes(lines: readonly Line[]): Scope[][] {
  const walk = (skip: string): Scope[][] => {
    const out: Scope[][] = new Array(lines.length)
    let stack: Scope[] = []
    lines.forEach((l, i) => {
      if (l.sign === skip) return
      if (l.sign === '…') {
        const h = hunkHeader(l)
        // a git hunk: the lines before it are gone; trust the header's scope instead
        if (h !== undefined) {
          const d = scopeDecl(h)
          stack = [{ row: i, text: h, name: d?.name ?? h, kind: d?.kind ?? 'function', indent: -1, header: true }]
        }
        out[i] = stack
        return
      }
      const t = l.text.trim()
      if (t && !isContinuation(t)) {
        const ind = indentOf(l.text)
        // pop the scopes this line is not inside; a header scope (unknown indent) only ends at column 0
        let k = stack.length
        while (k > 0) {
          const s = stack[k - 1]!
          if (s.header) {
            if (ind === 0 && (isCloser(t) || scopeDecl(t))) k--
            break
          }
          if (s.indent >= ind) k--
          else break
        }
        if (k !== stack.length) stack = stack.slice(0, k)
        const d = scopeDecl(l.text)
        if (d) {
          const s: Scope = { row: i, text: t, name: d.name, kind: d.kind, indent: ind }
          const top = stack[stack.length - 1]
          // the header's own declaration line showing up: replace the header with the real row
          stack = top?.header && top.text === t ? [...stack.slice(0, -1), s] : [...stack, s]
        }
      }
      out[i] = stack
    })
    return out
  }
  const fresh = walk('-') // new side: context, added and gap rows
  const old = walk('+') // old side: removed rows
  return lines.map((l, i) => (l.sign === '-' ? old[i]! : fresh[i]!) ?? [])
}

/**
 * The scopes to pin above row `line` (index into the diff lines): the ones whose declaration row is
 * above it (a declaration that is itself on screen needs no header). Innermost `max` are kept.
 */
export function stickyFor(scopes: readonly Scope[][], line: number, max = 3): Scope[] {
  if (line < 0) return []
  const chain = scopes[line] ?? []
  const above = chain.filter((s) => s.row < line)
  return above.length > max ? above.slice(above.length - max) : above
}

/**
 * Header rows to show when the scroller's top is at content offset `scrollTop`. The header covers
 * the first rows, so the row that decides is the one just below it; two passes settle the height.
 * `lineAtY(y)` maps a content offset to a diff line index (−1 for none).
 */
export function stickyAt(scopes: readonly Scope[][], lineAtY: (y: number) => number, scrollTop: number, rowH: number, max = 3): Scope[] {
  let n = 0
  let pick: Scope[] = []
  for (let pass = 0; pass < 3; pass++) {
    pick = stickyFor(scopes, lineAtY(scrollTop + n * rowH + rowH / 2), max)
    if (pick.length === n) break
    n = pick.length
  }
  return pick
}

/** Breadcrumb text for a chain: "Cart › checkout". */
export const scopePath = (chain: readonly Scope[]) => chain.map((s) => s.name).join(' › ')
