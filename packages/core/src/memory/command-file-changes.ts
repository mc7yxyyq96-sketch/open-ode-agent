/**
 * BL-188: which files a shell command changed — read from the command text alone (no running, no model call, ¥0), so
 * past-chat recaps and "which chat changed this file?" also count `sed -i`, `mv`/`cp`/`rm`/`touch`, `> file` and
 * `tee`, `git checkout -- f` / `git restore` / `git rm` / `git mv`, `perl -pi`, `prettier --write` and `patch f`.
 *
 * Deliberately conservative: a word with an unquoted `$`, backtick, glob or `~` can't be known from the text and is
 * left out; scripts, `git apply`, `git reset` and anything else whose files can't be read from the words are not
 * guessed. `cd dir`, `git -C dir` and `( … )` subshells move the folder paths resolve from. Here-documents
 * (`cat > f <<'EOF'`) are skipped so their lines are not read as commands.
 */
import path from 'node:path'

/** commands longer than this are read only up to here */
export const COMMAND_SCAN_CHARS = 20_000

interface Word {
  text: string
  /** some part was unquoted and had `$`, a backtick, a glob or a leading `~`: the real value can't be told */
  unknown: boolean
  /** an operator (`&&`, `|`, `;`, `>`, `(` …) rather than a word */
  op?: string
}

const OPS = ['&>>', '>>', '&>', '>|', '&&', '||', '<<-', '<<<', '<<', '>&', '<&', '|&', ';;', '>', '<', '|', ';', '&', '(', ')', '\n']

/** split a command into words and operators, roughly as bash would (quotes, escapes, comments, here-documents) */
export function shellWords(src: string): Word[] {
  const s = src.length > COMMAND_SCAN_CHARS ? src.slice(0, COMMAND_SCAN_CHARS) : src
  const out: Word[] = []
  const heredocs: Array<{ delim: string; strip: boolean }> = []
  let i = 0
  let cur: Word | undefined
  const flush = () => {
    if (cur) out.push(cur)
    cur = undefined
  }
  const word = () => (cur ??= { text: '', unknown: false })
  while (i < s.length) {
    const ch = s[i]!
    if (ch === '\n' && heredocs.length) {
      flush()
      out.push({ text: '\n', unknown: false, op: '\n' })
      i++
      // skip the here-document bodies, each up to its delimiter line
      for (const h of heredocs.splice(0)) {
        while (i < s.length) {
          const end = s.indexOf('\n', i)
          const line = s.slice(i, end < 0 ? s.length : end)
          i = end < 0 ? s.length : end + 1
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break
        }
      }
      continue
    }
    if (ch === ' ' || ch === '\t') {
      flush()
      i++
      continue
    }
    if (ch === '#' && !cur) {
      while (i < s.length && s[i] !== '\n') i++
      continue
    }
    if (ch === '\\') {
      if (s[i + 1] === '\n') {
        i += 2
        continue
      }
      word().text += s[i + 1] ?? ''
      i += 2
      continue
    }
    if (ch === "'") {
      const end = s.indexOf("'", i + 1)
      const w = word()
      w.text += s.slice(i + 1, end < 0 ? s.length : end)
      i = end < 0 ? s.length : end + 1
      continue
    }
    if (ch === '"') {
      const w = word()
      i++
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1]!)) {
          w.text += s[i + 1]
          i += 2
          continue
        }
        if (s[i] === '$' || s[i] === '`') w.unknown = true
        w.text += s[i]
        i++
      }
      i++
      continue
    }
    // `2>` / `1>>`: a file-descriptor number right before a redirect belongs to the redirect
    if (/[0-9]/.test(ch) && !cur) {
      const m = /^[0-9]+(>>|>&|>\||>|<&|<)/.exec(s.slice(i))
      if (m) {
        out.push({ text: m[1]!, unknown: false, op: m[1]! })
        i += m[0].length
        continue
      }
    }
    const op = OPS.find((o) => s.startsWith(o, i))
    if (op) {
      flush()
      out.push({ text: op, unknown: false, op })
      i += op.length
      if (op === '<<' || op === '<<-') {
        // the delimiter word (quotes removed) starts a here-document after the end of this line
        while (s[i] === ' ' || s[i] === '\t') i++
        const m = /^(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()]+))/.exec(s.slice(i))
        if (m) {
          heredocs.push({ delim: (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\/g, ''), strip: op === '<<-' })
          i += m[0].length
        }
      }
      continue
    }
    const w = word()
    if (ch === '$' || ch === '`' || ch === '*' || ch === '?' || ch === '[' || (ch === '~' && !w.text) || ch === '{') w.unknown = true
    w.text += ch
    i++
  }
  flush()
  return out
}

const PREFIXES = new Set(['sudo', 'command', 'builtin', 'exec', 'nohup', 'time', 'env', 'nice', 'xargs', 'npx', 'bunx'])
const WRITE_REDIRECTS = new Set(['>', '>>', '&>', '&>>', '>|'])
const SEPARATORS = new Set(['&&', '||', ';', '|', '|&', '&', '\n', ';;'])

/** non-option arguments (everything after `--` counts as an argument) */
function operands(args: Word[], withValue: Set<string> = new Set()): Word[] {
  const out: Word[] = []
  let dashdash = false
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (dashdash) out.push(a)
    else if (a.text === '--') dashdash = true
    else if (a.text.startsWith('-') && a.text !== '-') {
      if (withValue.has(a.text)) k++
    } else out.push(a)
  }
  return out
}

/** the files one simple command (already without redirects) changes, as words */
function commandTargets(argv: Word[]): { files: Word[]; cd?: Word; base?: Word } {
  let k = 0
  // VAR=value prefixes, sudo/env/time … wrappers
  while (k < argv.length) {
    const t = argv[k]!.text
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) && !argv[k]!.unknown) k++
    else if (PREFIXES.has(t)) {
      k++
      while (k < argv.length && argv[k]!.text.startsWith('-')) k++
    } else break
  }
  const cmdWord = argv[k]
  if (!cmdWord || cmdWord.unknown) return { files: [] }
  const cmd = path.basename(cmdWord.text)
  const args = argv.slice(k + 1)
  // `pnpm exec prettier …`, `yarn dlx …`: the tool after it
  if (['pnpm', 'yarn', 'npm', 'bun'].includes(cmd) && ['exec', 'dlx', 'x'].includes(args[0]?.text ?? '')) return commandTargets(args.slice(1))
  switch (cmd) {
    case 'cd':
    case 'pushd': {
      const ops = operands(args)
      // a bare `cd` goes home, which the text doesn't tell
      return { files: [], cd: ops[0] ?? { text: '', unknown: true } }
    }
    case 'sed':
    case 'gsed': {
      let inPlace = false
      let script = false
      const files: Word[] = []
      for (let j = 0; j < args.length; j++) {
        const a = args[j]!.text
        if (a === '-e' || a === '-f' || a === '--expression' || a === '--file') (script = true), j++
        else if (a.startsWith('--expression=') || a.startsWith('--file=')) script = true
        else if (a === '--in-place' || a.startsWith('--in-place=')) inPlace = true
        else if (a === '-l' || a === '--line-length') j++
        else if (/^-[a-zA-Z]+/.test(a) && !a.startsWith('--')) {
          const flags = a.slice(1)
          const at = flags.indexOf('i')
          if (at >= 0) {
            inPlace = true
            // BSD sed: `-i ''` / `-i .bak` takes the backup suffix as the next word
            if (flags === 'i' && args[j + 1] && (args[j + 1]!.text === '' || /^\.[\w.-]*$/.test(args[j + 1]!.text))) j++
          }
          const before = at >= 0 ? flags.slice(0, at) : flags
          if (before.includes('e') || before.includes('f')) (script = true), j++
        } else if (a.startsWith('--')) continue
        else if (!script) script = true
        else files.push(args[j]!)
      }
      return { files: inPlace ? files : [] }
    }
    case 'perl': {
      let inPlace = false
      let script = false
      const files: Word[] = []
      for (let j = 0; j < args.length; j++) {
        const a = args[j]!.text
        if (/^-[a-zA-Z]/.test(a)) {
          if (/^-[a-zA-Z]*i/.test(a)) inPlace = true
          if (/^-[a-zA-Z]*[eE]$/.test(a)) (script = true), j++
        } else if (!script) script = true
        else files.push(args[j]!)
      }
      return { files: inPlace ? files : [] }
    }
    case 'tee':
    case 'touch':
    case 'rm':
    case 'unlink':
    case 'shred':
      return { files: operands(args, new Set(cmd === 'touch' ? ['-d', '-r', '-t'] : [])) }
    case 'truncate':
      return { files: operands(args, new Set(['-s', '-r', '--size', '--reference'])) }
    case 'mv':
      return { files: operands(args, new Set(['-t', '-S', '--suffix', '--target-directory'])) }
    case 'cp':
    case 'install': {
      const ops = operands(args, new Set(['-t', '-S', '-m', '-o', '-g', '--target-directory', '--suffix', '--mode', '--owner', '--group']))
      if (ops.length < 2) return { files: [] }
      const dest = ops[ops.length - 1]!
      const srcs = ops.slice(0, -1)
      // several sources, or a destination ending in /, is a folder: each file lands inside it
      if (srcs.length > 1 || dest.text.endsWith('/')) return { files: srcs.map((s) => ({ text: path.join(dest.text, path.basename(s.text)), unknown: dest.unknown || s.unknown })) }
      return { files: [dest] }
    }
    case 'patch': {
      const ops = operands(args, new Set(['-p', '-i', '-o', '-d', '-F', '-B', '-r', '-D', '-V', '-z', '--input', '--output', '--directory']))
      return { files: ops.slice(0, 1) }
    }
    case 'prettier':
    case 'biome':
    case 'eslint': {
      const writes = args.some((a) => ['--write', '-w', '--fix', '--apply', '--apply-unsafe'].includes(a.text) || a.text.startsWith('--write='))
      const ops = operands(args, new Set(['--config', '-c', '--parser', '--plugin', '--ignore-path', '--rule', '--ext']))
      return { files: writes ? ops.filter((o) => o.text !== 'format' && o.text !== 'check' && o.text !== 'lint') : [] }
    }
    case 'git': {
      let j = 0
      let cd: Word | undefined
      while (j < args.length && args[j]!.text.startsWith('-')) {
        const a = args[j]!.text
        if (a === '-C') (cd = args[j + 1]), (j += 2)
        else if (a === '-c' || a === '--git-dir' || a === '--work-tree') j += 2
        else j++
      }
      const sub = args[j]?.text
      const rest = args.slice(j + 1)
      const files = (() => {
        switch (sub) {
          case 'checkout': {
            // without `--` the words could be branches; only the files after `--` are sure
            const dd = rest.findIndex((a) => a.text === '--')
            return dd >= 0 ? rest.slice(dd + 1) : []
          }
          case 'restore':
            return operands(rest, new Set(['-s', '--source']))
          case 'rm':
          case 'mv':
            return operands(rest)
          default:
            return []
        }
      })()
      return { files, ...(cd ? { base: cd } : {}) }
    }
    default:
      return { files: [] }
  }
}

/** a word that names a real file path we can know from the text */
const knowable = (w: Word | undefined): w is Word => !!w && !w.unknown && !!w.text && w.text !== '-' && !w.text.startsWith('/dev/') && !w.text.startsWith('/proc/')

/** absolute paths of the files `command` changes when run in `cwd` (first-change order, no duplicates) */
export function commandChangedFiles(command: string, cwd: string): string[] {
  const words = shellWords(command)
  const out: string[] = []
  const seen = new Set<string>()
  const UNKNOWN = '\0'
  const add = (w: Word | undefined, from: string) => {
    if (!knowable(w)) return
    if (from === UNKNOWN && !path.isAbsolute(w.text)) return
    const abs = path.resolve(from, w.text)
    if (!seen.has(abs)) (seen.add(abs), out.push(abs))
  }
  const join = (from: string, w: Word | undefined) => (!knowable(w) ? UNKNOWN : path.isAbsolute(w.text) ? path.resolve(w.text) : from === UNKNOWN ? UNKNOWN : path.resolve(from, w.text))
  let dir = cwd
  const stack: string[] = []
  let argv: Word[] = []
  const end = () => {
    if (!argv.length) return
    const t = commandTargets(argv)
    // `git -C x` resolves from x for itself only; `cd x` moves the folder for what follows
    const from = t.base ? join(dir, t.base) : dir
    for (const f of t.files) add(f, from)
    if (t.cd) dir = join(dir, t.cd)
    argv = []
  }
  for (let k = 0; k < words.length; k++) {
    const w = words[k]!
    if (!w.op) {
      argv.push(w)
      continue
    }
    if (WRITE_REDIRECTS.has(w.op)) {
      const target = words[k + 1]
      if (target && !target.op) {
        add(target, dir)
        k++
      }
    } else if (w.op === '<' || w.op === '<<<' || w.op === '>&' || w.op === '<&') {
      if (words[k + 1] && !words[k + 1]!.op) k++
    } else if (w.op === '<<' || w.op === '<<-') {
      // the delimiter was already taken by the tokenizer
    } else if (w.op === '(') {
      end()
      stack.push(dir)
    } else if (w.op === ')') {
      end()
      dir = stack.pop() ?? dir
    } else if (SEPARATORS.has(w.op)) end()
  }
  end()
  return out
}
