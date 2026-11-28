/**
 * Split a shell command line into its simple sub-commands so every piece can be
 * checked against permission rules. Splits on `&&`, `||`, `;`, `|`, `&`, newlines
 * and pulls out `$( ... )` / backtick substitutions as separate commands.
 *
 * A here-document (`<<TAG`, `<<'TAG'`, `<<"TAG"`, `<<-TAG`) is input to one command, not more
 * commands: its body is never split into sub-commands. An unquoted body still expands `$(…)` and
 * backticks, and those are checked. A `#` comment is not code, so `echo x # <<TAG` does not hide
 * the next line inside a here-document.
 *
 * Returns `null` if the command can't be parsed confidently (caller should ask).
 */
export function splitBashCommand(input: string): string[] | null {
  const out: string[] = []
  const subs: string[] = []
  const pending: HeredocOp[] = []
  let cur = ''
  let i = 0
  let quote: '"' | "'" | null = null
  let lineStart = 0
  const push = () => {
    const t = cur.trim()
    if (t) out.push(t)
    cur = ''
  }
  while (i < input.length) {
    const c = input[i]
    if (quote === "'") {
      if (c === "'") quote = null
      cur += c
      i++
      continue
    }
    if (c === '\\') {
      // a continued line while a here-document is open would hide the body; ask instead
      const nl = input[i + 1] === '\n' || (input[i + 1] === '\r' && input[i + 2] === '\n')
      if (nl && pending.length) return null
      cur += c + (input[i + 1] ?? '')
      i += 2
      continue
    }
    if (c === '$' && input[i + 1] === '(') {
      // command substitution (also inside double quotes)
      let depth = 1
      let j = i + 2
      let q: string | null = null
      while (j < input.length && depth > 0) {
        const d = input[j]
        if (q) {
          if (d === q) q = null
        } else if (d === "'" || d === '"') q = d
        else if (d === '(') depth++
        else if (d === ')') depth--
        j++
      }
      if (depth !== 0) return null
      subs.push(input.slice(i + 2, j - 1))
      cur += input.slice(i, j)
      i = j
      continue
    }
    if (c === '`') {
      const end = input.indexOf('`', i + 1)
      if (end === -1) return null
      subs.push(input.slice(i + 1, end))
      cur += input.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (quote === '"') {
      if (c === '"') quote = null
      cur += c
      i++
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      cur += c
      i++
      continue
    }
    // `#` starts a comment only as its own word. The rest of the line is not scanned, so a
    // `<<` inside the comment cannot swallow the next real command.
    if (c === '#' && (cur === '' || /\s$/.test(cur))) {
      while (i < input.length && input[i] !== '\n') i++
      continue
    }
    // `<<<` is a here-string, not a here-document. The second `<` of `<<<` must not start one either.
    if (c === '<' && input[i + 1] === '<' && input[i + 2] !== '<' && input[i - 1] !== '<') {
      const op = readHeredocOp(input, i)
      if (op === 'bad') return null
      pending.push(op)
      cur += op.raw
      i += op.raw.length
      continue
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      // subshells / groups: treat as separators
      if ((c === '{' || c === '}') && cur.trim() !== '' && !/\s$/.test(cur)) {
        cur += c // e.g. ${VAR} or brace expansion
        i++
        continue
      }
      push()
      i++
      continue
    }
    if (c === '&' && input[i + 1] === '&') { push(); i += 2; continue }
    if (c === '|' && input[i + 1] === '|') { push(); i += 2; continue }
    // `>&`, `&>` and `>|` are redirections, not `&` / `|` between two commands (`\>` is a plain character: `echo \>| sh` is a pipe)
    const afterRedirect = input[i - 1] === '>' && !escaped(input, i - 1)
    if (c === '&' && (afterRedirect || input[i + 1] === '>')) { cur += c; i++; continue }
    if (c === '|' && afterRedirect && input[i + 1] !== '|') { cur += c; i++; continue }
    if (c === '\n' || (c === '\r' && input[i + 1] === '\n')) {
      const line = input.slice(lineStart, i)
      i += c === '\r' ? 2 : 1
      if (pending.length) {
        // a here-document fed to a shell (`bash <<EOF`, `cat <<'EOF' | sh`) is code: its body is checked as commands, quoted or not
        const body = takeHeredocBodies(input, i, pending, SHELL_WORD.test(line))
        if (!body) return null
        subs.push(...body.subs)
        i = body.i
      }
      lineStart = i
      push()
      continue
    }
    if (c === '|' || c === ';' || c === '&') { push(); i++; continue }
    cur += c
    i++
  }
  if (quote) return null
  // `<<TAG` with no following newline has no body in this string (a here-document body starts on the next line).
  // Callers that already removed the body, such as outside-sandbox, still need the operator to split as text.
  push()
  for (const s of subs) {
    const inner = splitBashCommand(s)
    if (inner === null) return null
    out.push(...inner)
  }
  return out
}

/** is the character at `at` escaped by a backslash (an odd number of them in front)? */
function escaped(input: string, at: number): boolean {
  let n = 0
  for (let j = at - 1; j >= 0 && input[j] === '\\'; j--) n++
  return n % 2 === 1
}

interface HeredocOp {
  /** the `<<` operator as typed, including its delimiter */
  raw: string
  tag: string
  /** unquoted delimiter: the body expands `$(…)` and backticks */
  expand: boolean
  /** `<<-` strips leading tabs on each body line and on the closing line */
  tabs: boolean
}

/** `<<TAG` / `<<'TAG'` / `<<"TAG"` / `<<-TAG` at `i`, or `'bad'` when it isn't a delimiter we can read. */
function readHeredocOp(input: string, i: number): HeredocOp | 'bad' {
  let j = i + 2
  const tabs = input[j] === '-'
  if (tabs) j++
  while (input[j] === ' ' || input[j] === '\t') j++
  if (j >= input.length || input[j] === '\n' || input[j] === '\r') return 'bad'
  let tag = ''
  let expand = true
  const start = j
  const stop = (ch: string) => /[\s;&|<>()]/.test(ch)
  while (j < input.length && !stop(input[j]!)) {
    const ch = input[j]!
    if (ch === '\\') {
      expand = false
      j++
      if (j >= input.length || input[j] === '\n' || input[j] === '\r') return 'bad'
      tag += input[j]
      j++
      continue
    }
    if (ch === "'" || ch === '"') {
      expand = false
      const q = ch
      j++
      while (j < input.length && input[j] !== q) {
        if (input[j] === '\n' || input[j] === '\r') return 'bad'
        if (input[j] === '\\' && q === '"' && j + 1 < input.length) {
          tag += input[j + 1]
          j += 2
          continue
        }
        tag += input[j]
        j++
      }
      if (input[j] !== q) return 'bad'
      j++
      continue
    }
    tag += ch
    j++
  }
  if (j === start) return 'bad'
  return { raw: input.slice(i, j), tag, expand, tabs }
}

/** Drop pending here-document bodies starting at `i`. Unquoted bodies contribute their command substitutions. */
/** a shell interpreter (or `eval` / `source` / `.`) as a word on the line that opened a here-document */
const SHELL_WORD = /(?:^|[\s|;&(`/])(?:(?:ba|z|da|k|mk|tc|c|fi|a)?sh|busybox|eval|source|\.)(?=$|[\s|;&)`])/

function takeHeredocBodies(input: string, i: number, pending: HeredocOp[], code = false): { i: number; subs: string[] } | null {
  const subs: string[] = []
  for (const h of pending) {
    const bodyStart = i
    let closed = false
    while (i <= input.length) {
      const end = input.indexOf('\n', i)
      const stop = end < 0 ? input.length : end
      let line = input.slice(i, stop)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.tag) {
        if (code) subs.push(input.slice(bodyStart, i))
        else if (h.expand) {
          const got = heredocSubs(input.slice(bodyStart, i))
          if (got === null) return null
          subs.push(...got)
        }
        i = end < 0 ? input.length : end + 1
        closed = true
        break
      }
      if (end < 0) break
      i = end + 1
    }
    if (!closed) return null
  }
  pending.length = 0
  return { i, subs }
}

/**
 * Command substitutions in an unquoted here-document body. Quotes do not protect them (the body is expanded
 * like a double-quoted string); a backslash protects the next character. Arithmetic `$((…))` is not a command.
 */
function heredocSubs(body: string): string[] | null {
  const out: string[] = []
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') {
      i++
      continue
    }
    if (body[i] === '`') {
      const end = body.indexOf('`', i + 1)
      if (end < 0) return null
      out.push(body.slice(i + 1, end))
      i = end
      continue
    }
    if (body[i] !== '$' || body[i + 1] !== '(') continue
    if (body[i + 2] === '(') {
      const end = closeDelim(body, i + 3, ')')
      if (end < 0 || body[end + 1] !== ')') return null
      // arithmetic is not a command, but `$(…)` and backticks inside it still run
      const inner = heredocSubs(body.slice(i + 3, end))
      if (inner === null) return null
      out.push(...inner)
      i = end + 1
      continue
    }
    const end = closeDelim(body, i + 2, ')')
    if (end < 0) return null
    out.push(body.slice(i + 2, end))
    i = end
  }
  return out
}

/** index of the `close` that matches one opened just before `from` (quotes respected), or -1 */
function closeDelim(s: string, from: number, close: string): number {
  let depth = 1
  let q: string | null = null
  for (let j = from; j < s.length; j++) {
    const d = s[j]
    if (q === "'") {
      if (d === "'") q = null
      continue
    }
    if (d === '\\') {
      j++
      continue
    }
    if (q === '"') {
      if (d === '"') q = null
      continue
    }
    if (d === "'" || d === '"') q = d
    else if (d === '(') depth++
    else if (d === close && --depth === 0) return j
  }
  return -1
}
