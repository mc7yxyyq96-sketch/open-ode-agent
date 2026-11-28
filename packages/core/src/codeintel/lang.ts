/**
 * BL-070: language detection and a small lexer that blanks out comments and string contents.
 *
 * The masked text keeps every offset and newline of the original, so brace depth, indentation and
 * keyword positions can be read from it while names and import specifiers are read from the original.
 */

export type CodeLang = 'ts' | 'js' | 'py' | 'go' | 'rust' | 'java' | 'c' | 'cpp'

export const LANG_LABEL: Record<CodeLang, string> = {
  ts: 'TypeScript',
  js: 'JavaScript',
  py: 'Python',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
}

const EXT: Record<string, CodeLang> = {
  ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  py: 'py', pyi: 'py',
  go: 'go',
  rs: 'rust',
  java: 'java',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
}

/** language of a path by extension; minified bundles and generated declaration maps are skipped */
export function langOf(file: string): CodeLang | undefined {
  const base = file.slice(file.lastIndexOf('/') + 1).toLowerCase()
  if (/\.min\.[cm]?js$/.test(base) || /\.bundle\.[cm]?js$/.test(base)) return undefined
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return undefined
  return EXT[base.slice(dot + 1)]
}

/** C-like brace languages (everything but Python) */
export const braceLang = (l: CodeLang) => l !== 'py'

/**
 * Replace comments and the contents of string/char literals with spaces (quotes stay). Newlines are kept,
 * so line numbers and offsets match the original exactly.
 */
export function maskCode(src: string, lang: CodeLang): string {
  const out = src.split('')
  const n = src.length
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== '\n') out[k] = ' '
  }
  const hashComment = lang === 'py'
  const slashComment = lang !== 'py'
  let i = 0
  while (i < n) {
    const c = src[i]!
    // comments
    if (slashComment && c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i)
      const end = e < 0 ? n : e
      blank(i, end)
      i = end
      continue
    }
    if (slashComment && c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      const end = e < 0 ? n : e + 2
      blank(i, end)
      i = end
      continue
    }
    if (hashComment && c === '#') {
      const e = src.indexOf('\n', i)
      const end = e < 0 ? n : e
      blank(i, end)
      i = end
      continue
    }
    // JS/TS regex literals (a quote inside /'/g must not start a string)
    if ((lang === 'ts' || lang === 'js') && c === '/' && regexAllowed(src, i)) {
      let j = i + 1
      let cls = false
      while (j < n && src[j] !== '\n') {
        const d = src[j]!
        if (d === '\\') { j += 2; continue }
        if (d === '[') cls = true
        else if (d === ']') cls = false
        else if (d === '/' && !cls) break
        j++
      }
      if (src[j] === '/') {
        blank(i + 1, j)
        i = j + 1
        continue
      }
    }
    // triple-quoted strings (Python, Java text blocks)
    if ((lang === 'py' || lang === 'java') && (c === '"' || (c === "'" && lang === 'py')) && src[i + 1] === c && src[i + 2] === c) {
      const q = c + c + c
      const e = src.indexOf(q, i + 3)
      const end = e < 0 ? n : e + 3
      blank(i + 3, end - 3)
      i = end
      continue
    }
    // Rust raw strings r"..." / r#"..."#
    if (lang === 'rust' && c === 'r' && (src[i + 1] === '"' || src[i + 1] === '#') && !/[\w]/.test(src[i - 1] ?? '')) {
      let j = i + 1
      let hashes = 0
      while (src[j] === '#') { hashes++; j++ }
      if (src[j] === '"') {
        const close = '"' + '#'.repeat(hashes)
        const e = src.indexOf(close, j + 1)
        const end = e < 0 ? n : e + close.length
        blank(j + 1, end - close.length)
        i = end
        continue
      }
    }
    // Rust lifetimes ('a, 'static) are not char literals
    if (c === "'" && lang === 'rust' && !/^'(?:\\.[^']*|[^'\\])'/.test(src.slice(i, i + 12))) {
      i++
      continue
    }
    const isQuote = c === '"' || c === "'" || (c === '`' && (lang === 'ts' || lang === 'js' || lang === 'go'))
    if (isQuote) {
      const multiline = c === '`'
      let j = i + 1
      while (j < n) {
        const d = src[j]!
        if (d === '\\' && !(lang === 'go' && c === '`')) { j += 2; continue }
        if (d === c) break
        if (d === '\n' && !multiline) break // unterminated: stop at the line end
        j++
      }
      blank(i + 1, j)
      i = j + 1
      continue
    }
    i++
  }
  return out.join('')
}

/** a `/` at `i` starts a regex literal (not division) when it follows an operator, a bracket or a keyword */
function regexAllowed(src: string, i: number): boolean {
  let k = i - 1
  while (k >= 0 && (src[k] === ' ' || src[k] === '\t')) k--
  if (k < 0 || src[k] === '\n') return true
  const p = src[k]!
  if ('(,=:[!&|?{};+-*%<>~^'.includes(p)) return true
  if (/[\w$]/.test(p)) {
    let s = k
    while (s > 0 && /[\w$]/.test(src[s - 1]!)) s--
    return /^(?:return|typeof|case|in|of|delete|void|throw|new|yield|await)$/.test(src.slice(s, k + 1))
  }
  return false
}

const IDENT = /[A-Za-z_$][\w$]*/g

/** identifiers in masked code (comments and strings already blanked) */
export function identifiers(masked: string): string[] {
  return masked.match(IDENT) ?? []
}
