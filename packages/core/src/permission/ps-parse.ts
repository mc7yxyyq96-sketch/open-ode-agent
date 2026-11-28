/**
 * BL-213: permission rules for Windows shells. On Windows without Git Bash the Bash tool runs commands in
 * Windows PowerShell (BL-209), and goal checks run in cmd.exe. Their syntax is not bash: in PowerShell `\` is a
 * plain path character and the backtick is the escape, `{ … }` script blocks and `$( … )` / `@( … )` hold more
 * commands, `&` at the start is the call operator, and command names are case-insensitive with many aliases
 * (`rm`, `del`, `ri` are all Remove-Item). The bash splitter got these wrong: every backslash path or backtick
 * made the command unparseable (so every command asked, even with an allow rule), and a deny rule for
 * `Remove-Item*` didn't catch `del` or `remove-item`.
 *
 * Everything here is pure (no shell is started) and conservative: anything it can't read confidently returns
 * `null`, and the caller asks the user.
 */

export type CommandShell = 'bash' | 'powershell' | 'cmd'

/**
 * Split a PowerShell command line into its simple commands: on `;`, `|`, `&&`, `||`, newlines, a trailing `&`
 * (background job in PowerShell 7) and `(`/`)`; script blocks `{ … }` and sub-expressions `$( … )` / `@( … )`
 * (also inside "double quotes") become their own commands. `#` comments are dropped. Returns `null` for what it
 * can't read safely: unclosed quotes/brackets, the `--%` stop-parsing token, expandable here-strings with `$(`.
 */
export function splitPowerShellCommand(input: string): string[] | null {
  const out: string[] = []
  const subs: string[] = []
  let cur = ''
  let i = 0
  let quote: '"' | "'" | null = null
  const push = () => {
    const t = cur.trim()
    if (t) out.push(t)
    cur = ''
  }
  const atTokenStart = () => cur === '' || /\s$/.test(cur)
  while (i < input.length) {
    const c = input[i]
    if (quote === "'") {
      // '' inside single quotes is a literal quote: closing and reopening gives the same result
      if (c === "'") quote = null
      cur += c
      i++
      continue
    }
    if (c === '`') {
      // the escape character (also inside double quotes)
      if (i + 1 >= input.length) return null
      cur += c + input[i + 1]
      i += 2
      continue
    }
    if ((c === '$' || c === '@') && input[i + 1] === '(') {
      // sub-expression / array sub-expression: runs commands, also inside double quotes
      const end = closing(input, i + 2, '(', ')')
      if (end === -1) return null
      subs.push(input.slice(i + 2, end))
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
    if (c === '@' && (input[i + 1] === '"' || input[i + 1] === "'") && /^[ \t]*\r?\n/.test(input.slice(i + 2))) {
      // here-string: @"<newline> … <newline>"@
      const q = input[i + 1]
      const m = new RegExp(`\\n[ \\t]*${q}@`).exec(input.slice(i + 2))
      if (!m) return null
      const body = input.slice(i + 2, i + 2 + m.index)
      if (q === '"' && /[$@]\(/.test(body)) return null
      const end = i + 2 + m.index + m[0].length
      cur += input.slice(i, end)
      i = end
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      cur += c
      i++
      continue
    }
    if (c === '<' && input[i + 1] === '#') {
      const end = input.indexOf('#>', i + 2)
      if (end === -1) return null
      cur += ' '
      i = end + 2
      continue
    }
    if (c === '#' && atTokenStart()) {
      while (i < input.length && input[i] !== '\n') i++
      continue
    }
    if (c === '-' && input.startsWith('--%', i) && atTokenStart()) return null
    if (c === '$' && input[i + 1] === '{') {
      // ${env:ProgramFiles(x86)} style variable name
      const end = input.indexOf('}', i + 2)
      if (end === -1) return null
      cur += input.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      push()
      i++
      continue
    }
    if (c === '&' && input[i + 1] === '&') { push(); i += 2; continue }
    if (c === '|' && input[i + 1] === '|') { push(); i += 2; continue }
    if (c === '&' && (input[i - 1] === '>' || input[i + 1] === '>')) { cur += c; i++; continue }
    if (c === '&') {
      // `& 'C:\tool.exe' args` is the call operator; `cmd &` (PowerShell 7) runs it in the background
      if (cur.trim() === '') { cur += c; i++; continue }
      push()
      i++
      continue
    }
    if (c === '|' || c === ';' || c === '\n' || c === '\r') { push(); i++; continue }
    cur += c
    i++
  }
  if (quote) return null
  push()
  for (const s of subs) {
    const inner = splitPowerShellCommand(s)
    if (inner === null) return null
    out.push(...inner)
  }
  return out.filter((c) => c !== '&')
}

/** index of the bracket that closes one opened just before `from` (quotes and backtick escapes respected), or -1 */
function closing(s: string, from: number, open: string, close: string): number {
  let depth = 1
  let q: string | null = null
  for (let j = from; j < s.length; j++) {
    const d = s[j]
    if (q === "'") {
      if (d === "'") q = null
      continue
    }
    if (d === '`') { j++; continue }
    if (q === '"') {
      if (d === '"') q = null
      continue
    }
    if (d === "'" || d === '"') q = d
    else if (d === open) depth++
    else if (d === close && --depth === 0) return j
  }
  return -1
}

/**
 * Split a cmd.exe command line (goal checks on Windows run in `cmd /d /s /c`): on `&`, `&&`, `||`, `|`, newlines
 * and `(`/`)`; `^` escapes the next character; `2>&1` stays. Returns `null` for an unclosed quote.
 */
export function splitCmdCommand(input: string): string[] | null {
  const out: string[] = []
  let cur = ''
  let quote = false
  const push = () => {
    const t = cur.trim()
    if (t) out.push(t)
    cur = ''
  }
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (quote) {
      if (c === '"') quote = false
      cur += c
      continue
    }
    if (c === '^') {
      cur += input[i + 1] ?? ''
      i++
      continue
    }
    if (c === '"') { quote = true; cur += c; continue }
    if (c === '&' && (input[i - 1] === '>' || input[i + 1] === '>')) { cur += c; continue }
    if ((c === '&' || c === '|') && input[i + 1] === c) { push(); i++; continue }
    if (c === '&' || c === '|' || c === '\n' || c === '\r' || c === '(' || c === ')') { push(); continue }
    cur += c
  }
  if (quote) return null
  push()
  return out
}

/** split a command line for the given shell (`null`: can't be read safely) */
export function splitShellCommand(input: string, shell: CommandShell, bash: (s: string) => string[] | null): string[] | null {
  if (shell === 'powershell') return splitPowerShellCommand(input)
  if (shell === 'cmd') return splitCmdCommand(input)
  return bash(input)
}

/** PowerShell's built-in aliases (Windows PowerShell 5.1 and 7) for the commands rules usually name, lower case */
export const PS_ALIASES: Record<string, string> = {
  // files and folders
  ls: 'Get-ChildItem', dir: 'Get-ChildItem', gci: 'Get-ChildItem',
  cat: 'Get-Content', type: 'Get-Content', gc: 'Get-Content',
  rm: 'Remove-Item', del: 'Remove-Item', erase: 'Remove-Item', rd: 'Remove-Item', rmdir: 'Remove-Item', ri: 'Remove-Item',
  cp: 'Copy-Item', copy: 'Copy-Item', cpi: 'Copy-Item',
  mv: 'Move-Item', move: 'Move-Item', mi: 'Move-Item',
  ren: 'Rename-Item', rni: 'Rename-Item',
  ni: 'New-Item', md: 'mkdir',
  sc: 'Set-Content', ac: 'Add-Content', clc: 'Clear-Content',
  cd: 'Set-Location', chdir: 'Set-Location', sl: 'Set-Location', pushd: 'Push-Location', popd: 'Pop-Location',
  pwd: 'Get-Location', gl: 'Get-Location',
  gi: 'Get-Item', gp: 'Get-ItemProperty', sp: 'Set-ItemProperty', rp: 'Remove-ItemProperty',
  // output and pipelines
  echo: 'Write-Output', write: 'Write-Output',
  where: 'Where-Object', '?': 'Where-Object', foreach: 'ForEach-Object', '%': 'ForEach-Object',
  select: 'Select-Object', sort: 'Sort-Object', measure: 'Measure-Object', group: 'Group-Object', tee: 'Tee-Object',
  ft: 'Format-Table', fl: 'Format-List', fw: 'Format-Wide', oh: 'Out-Host',
  sls: 'Select-String', cls: 'Clear-Host', clear: 'Clear-Host', h: 'Get-History', history: 'Get-History',
  // processes, web, code
  ps: 'Get-Process', gps: 'Get-Process', kill: 'Stop-Process', spps: 'Stop-Process', start: 'Start-Process', saps: 'Start-Process',
  sleep: 'Start-Sleep', iwr: 'Invoke-WebRequest', curl: 'Invoke-WebRequest', wget: 'Invoke-WebRequest', irm: 'Invoke-RestMethod',
  iex: 'Invoke-Expression', icm: 'Invoke-Command', ii: 'Invoke-Item', sajb: 'Start-Job', gcm: 'Get-Command', man: 'help',
  gsv: 'Get-Service', sasv: 'Start-Service', spsv: 'Stop-Service',
  gv: 'Get-Variable', sv: 'Set-Variable', set: 'Set-Variable', rv: 'Remove-Variable', gal: 'Get-Alias',
}

const PROGRAM_EXT = /\.(?:exe|cmd|bat|com)$/i

/** first word of a command (quotes removed, `&`/`.` call operator skipped) and the rest after it */
export function commandHead(c: string): { call: boolean; name: string; rest: string } {
  let s = c.trim()
  let call = false
  const op = /^[&.](?=\s)\s*/.exec(s)
  if (op) {
    call = true
    s = s.slice(op[0].length)
  }
  const q = /^(?:'((?:[^']|'')*)'|"([^"]*)")/.exec(s)
  if (q) return { call, name: q[1] !== undefined ? q[1].replace(/''/g, "'") : q[2]!, rest: s.slice(q[0].length) }
  const m = /^\S+/.exec(s)
  return { call, name: m?.[0] ?? '', rest: m ? s.slice(m[0].length) : '' }
}

const hasDir = (name: string) => /[\\/:]/.test(name)
const baseOf = (name: string) => name.split(/[\\/]/).pop() ?? name

/**
 * The spellings of one PowerShell or cmd command that rules are matched against (compared case-insensitively).
 * - `narrow` (allow rules): the command as written, without the call operator / quotes around its name, with
 *   its alias expanded (`ls src` → `Get-ChildItem src`) and a bare `git.exe` read as `git`. A program given by a
 *   path (`.\tools\git.exe status`) keeps its path, so `Bash(git *)` doesn't allow some other git.exe.
 * - broad (deny/ask rules and safety checks): also the program's base name, so `Bash(git push*)` also catches
 *   `& "C:\Program Files\Git\cmd\git.exe" push`.
 */
export function commandForms(c: string, shell: Exclude<CommandShell, 'bash'>, o: { narrow?: boolean } = {}): string[] {
  const forms = new Set<string>([c.trim()])
  const { name, rest } = commandHead(c)
  if (!name) return [...forms]
  const add = (n: string) => {
    forms.add((n + rest).trim())
    const alias = shell === 'powershell' ? PS_ALIASES[n.toLowerCase()] : undefined
    if (alias) forms.add((alias + rest).trim())
    if (PROGRAM_EXT.test(n)) {
      const bare = n.replace(PROGRAM_EXT, '')
      forms.add((bare + rest).trim())
      const a2 = shell === 'powershell' ? PS_ALIASES[bare.toLowerCase()] : undefined
      if (a2) forms.add((a2 + rest).trim())
    }
  }
  if (!hasDir(name)) add(name)
  else {
    forms.add((name + rest).trim())
    if (!o.narrow) add(baseOf(name))
  }
  return [...forms]
}

/** the canonical (alias-expanded, lower-case) command name and its argument words, for the safety checks */
function canonical(c: string, shell: Exclude<CommandShell, 'bash'>): { name: string; args: string[] } {
  const { name, rest } = commandHead(c)
  let n = baseOf(name).replace(PROGRAM_EXT, '')
  if (shell === 'powershell') n = PS_ALIASES[n.toLowerCase()] ?? n
  return { name: n.toLowerCase(), args: rest.trim() ? rest.trim().split(/\s+/) : [] }
}

/** a PowerShell parameter: `-Recurse`, `-rec`, `-Force:$true` → `recurse`/`rec`/`force` */
const paramOf = (w: string) => (/^-([a-z][\w]*)(?::.*)?$/i.exec(w)?.[1] ?? '').toLowerCase()
/** PowerShell accepts any unambiguous prefix of a parameter name */
const isParam = (w: string, full: string, min = 1) => {
  const p = paramOf(w)
  return p.length >= min && full.startsWith(p)
}

/**
 * BL-213: the built-in safety checks for PowerShell / cmd commands (they always ask, like `sudo` or `rm -rf` in
 * bash). `subs` are the split commands, `whole` the full line. Returns the reason, or null.
 */
export function windowsSafetyCheck(subs: string[], whole: string, shell: Exclude<CommandShell, 'bash'>): string | null {
  if (shell === 'powershell') {
    const download = /\b(?:invoke-webrequest|iwr|invoke-restmethod|irm|curl|wget|start-bitstransfer)\b|downloadstring|downloadfile|net\.webclient/i
    const run = /\b(?:invoke-expression|iex)\b|\|\s*(?:&\s*)?(?:powershell|pwsh|cmd)(?:\.exe)?\b/i
    if (download.test(whole) && run.test(whole)) return 'dangerous command: pipes a download into a shell'
  }
  for (const c of subs) {
    const { name, args } = canonical(c, shell)
    const low = args.map((a) => a.toLowerCase())
    if (name === 'sudo' || name === 'gsudo' || name === 'runas') return 'dangerous command: runs as administrator'
    if (name === 'start-process' && low.some((a, i) => isParam(a, 'verb', 1) && /^['"]?runas/.test(low[i + 1] ?? ''))) return 'dangerous command: runs as administrator (Start-Process -Verb RunAs)'
    if (name === 'git' && low[0] === 'push' && low.some((a) => a === '--force' || a === '-f' || a === '--force-with-lease' || a.startsWith('--force-with-lease='))) return 'dangerous command: force push'
    if (['format-volume', 'clear-disk', 'initialize-disk', 'diskpart', 'format'].includes(name)) return 'dangerous command: raw disk operation'
    if (['stop-computer', 'restart-computer', 'shutdown'].includes(name)) return 'dangerous command: shuts down or restarts the computer'
    if (name === 'set-executionpolicy') return 'dangerous command: changes the PowerShell script policy'
    if (shell === 'powershell') {
      if (name === 'remove-item') {
        // -Recurse (-r, -rec…) with -Force (-fo…, or -f); `rm -rf` style too
        const bashStyle = (a: string) => /^-[rfv]+$/.test(a) && a.includes('r') && a.includes('f')
        const recurse = low.some((a) => isParam(a, 'recurse') || bashStyle(a))
        const force = low.some((a) => isParam(a, 'force') || bashStyle(a))
        if (recurse && force) return 'dangerous command: recursive force delete (Remove-Item -Recurse -Force)'
      }
      if (name === 'invoke-expression') return 'runs a text as code (Invoke-Expression), which can’t be checked'
      if ((name === 'powershell' || name === 'pwsh') && low.some((a) => isParam(a, 'encodedcommand', 1))) return 'runs a hidden (encoded) PowerShell command'
      if (name === 'get-content' && low.some((a) => /(?:^|[\\/'"])\.env(?:\.|['"]?$)/.test(a))) return 'reads a possible secret file (.env)'
    } else {
      // cmd: rd /s /q, del /s /q (or /f)
      const sw = new Set(low.filter((a) => a.startsWith('/')))
      if ((name === 'rd' || name === 'rmdir') && sw.has('/s') && sw.has('/q')) return 'dangerous command: recursive force delete (rd /s /q)'
      if ((name === 'del' || name === 'erase') && sw.has('/s') && (sw.has('/q') || sw.has('/f'))) return 'dangerous command: recursive force delete (del /s /q)'
      if (name === 'type' && low.some((a) => /(?:^|[\\/"])\.env(?:\.|"?$)/.test(a))) return 'reads a possible secret file (.env)'
    }
  }
  return null
}

/** `cd` / `Set-Location` / `Push-Location` into some folder: the folder (quotes removed), or undefined */
export function windowsCdTarget(c: string, shell: Exclude<CommandShell, 'bash'>): string | undefined | null {
  const { name, rest } = commandHead(c)
  const n = (shell === 'powershell' ? PS_ALIASES[name.toLowerCase()] ?? name : name).toLowerCase()
  const cds = shell === 'powershell' ? ['set-location', 'push-location'] : ['cd', 'chdir', 'pushd']
  if (!cds.includes(n)) return null
  let r = rest.trim()
  if (shell === 'cmd') r = r.replace(/^\/d\s+/i, '')
  else r = r.replace(/^-(?:literalpath|path|lp)\s+/i, '')
  if (!r) return undefined
  const q = /^(?:'((?:[^']|'')*)'|"([^"]*)"|(\S+))\s*$/.exec(r)
  if (!q) return null
  return q[1] !== undefined ? q[1].replace(/''/g, "'") : (q[2] ?? q[3])
}
