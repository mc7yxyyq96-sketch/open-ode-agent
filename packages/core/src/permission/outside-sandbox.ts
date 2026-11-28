/**
 * BL-280: "always allow" for commands that run outside the OS sandbox.
 *
 * Leaving the sandbox used to be approved one call at a time. The user can now allow a KIND of command for good, with
 * a `BashOutsideSandbox(<pattern>)` rule (e.g. `BashOutsideSandbox(ssh admin@192.0.2.10 *)`). It is its own rule
 * name, so ordinary `Bash(...)` allow rules (which only let a command run inside the sandbox) never let one leave it.
 *
 * Kept narrow on purpose:
 * - a dangerous command (sudo, rm -rf, mkfs, dd of=, curl|sh, force push, reboot…) anywhere in the text — even inside
 *   quotes or a heredoc that runs on another machine — always asks and is never offered "always";
 * - every command of the line must be covered by an allow rule, apart from `cd` into the workspace and plain output
 *   filters (head, tail, wc, sort, uniq, grep) at the end of a pipe;
 * - a command that writes to a local file (`> file`) or pulls in an unquoted heredoc is never allowed by a rule;
 * - shells, interpreters and system tools (bash -c, python -c, sudo, rm, chmod…) get no "always" offer.
 */

export const OUTSIDE_SANDBOX_RULE = 'BashOutsideSandbox'

/** what follows "dangerous command: " for a bash command, here and in bash-danger.ts (the UIs translate these) */
export const BASH_DANGER_WHY = [
  'uses sudo',
  'switches user (su)',
  'raw disk operation',
  'pipes a download into a shell',
  'force push',
  'shuts down or restarts the computer',
  'fork bomb',
  'changes permissions of /',
  'recursive force delete (rm -rf)',
  'recursive delete (rm -r)',
] as const
export type BashDangerWhy = (typeof BASH_DANGER_WHY)[number]

const DANGER: Array<[RegExp, BashDangerWhy]> = [
  [/(?:^|[^\w-])(?:sudo|doas|pkexec)(?![\w-])/, 'uses sudo'],
  [/(?:^|[\s;&|('"`])su(?:\s+-\w*)*(?:\s+\w+)?\s*(?:$|[;&|)'"`\n]|\s-c\b)/m, 'switches user (su)'],
  [/\bmkfs(?:\.\w+)?\b/, 'raw disk operation'],
  [/(?:^|[\s;&|('"`])dd\s[^\n]*\bof=/m, 'raw disk operation'],
  [/>\s*\/dev\/(?:sd|disk|nvme|hd)/, 'raw disk operation'],
  [/\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/, 'pipes a download into a shell'],
  [/\bgit\s+push\b[^\n;&|]*(?:\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+\S)/, 'force push'],
  [/(?:^|[\s;&|('"`])(?:shutdown|reboot|halt|poweroff|init\s+[06])(?![\w-])/m, 'shuts down or restarts the computer'],
  [/:\s*\(\s*\)\s*\{/, 'fork bomb'],
  [/\b(?:chmod|chown)\s+(?:-\w*R\w*|--recursive)\b[^\n;&|]*\s\/(?:\s|$|['"])/m, 'changes permissions of /'],
]

/** Why this command text is dangerous (looked at as a whole: quotes and heredocs included), or null. */
export function dangerAnywhere(text: string): string | null {
  for (const [re, why] of DANGER) if (re.test(text)) return `dangerous command: ${why}`
  if (hasRecursiveForceRm(text)) return 'dangerous command: recursive force delete (rm -rf)'
  return null
}

function hasRecursiveForceRm(text: string): boolean {
  const re = /(?:^|[^\w./-])(?:\S*\/)?rm((?:\s+[^\s;&|)'"`]+)*)/gm
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const words = (m[1] ?? '').trim().split(/\s+/).filter((w) => w.startsWith('-'))
    const short = words.filter((w) => !w.startsWith('--')).join('')
    if ((/[rR]/.test(short) || words.includes('--recursive')) && (/f/.test(short) || words.includes('--force'))) return true
  }
  return false
}

/**
 * Drop the bodies of quoted heredocs (`<<'EOS'`, `<<"EOS"`, `<<\EOS`, `<<-'EOS'`): with a quoted delimiter the body is
 * plain input (to `ssh … bash -s` it is what runs on the other machine), not commands run here. Unquoted heredocs
 * stay (their body can run `$(…)` here). Returns null when a quoted heredoc never ends.
 */
export function stripQuotedHeredocs(text: string): string | null {
  const lines = text.split('\n')
  const out: string[] = []
  let quote: '"' | "'" | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    out.push(line)
    const ends: Array<{ tag: string; tabs: boolean }> = []
    for (let j = 0; j < line.length; j++) {
      const c = line[j]
      if (quote) {
        if (c === quote) quote = null
        else if (c === '\\' && quote === '"') j++
        continue
      }
      if (c === '\\') {
        j++
        continue
      }
      if (c === "'" || c === '"') {
        quote = c
        continue
      }
      if (c === '#' && (j === 0 || /\s/.test(line[j - 1]!))) break
      if (c === '<' && line[j + 1] === '<' && line[j + 2] !== '<') {
        const m = /^<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\(\w+)|([\w.-]+))/.exec(line.slice(j))
        if (m) {
          const tag = m[2] ?? m[3] ?? m[4]
          if (tag) ends.push({ tag, tabs: m[1] === '-' })
          j += m[0].length - 1
        }
      }
    }
    for (const h of ends) {
      let k = i + 1
      while (k < lines.length && (h.tabs ? lines[k]!.replace(/^\t+/, '') : lines[k]) !== h.tag) k++
      if (k >= lines.length) return null
      i = k
    }
  }
  return out.join('\n')
}

/** split one simple command into words (quotes kept on the word, so the rule shows what was typed) */
function words(c: string): string[] {
  const out: string[] = []
  let cur = ''
  let q: string | null = null
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]!
    if (q) {
      cur += ch
      if (ch === q) q = null
      continue
    }
    if (ch === "'" || ch === '"') {
      q = ch
      cur += ch
      continue
    }
    if (ch === '\\') {
      cur += ch + (c[i + 1] ?? '')
      i++
      continue
    }
    if (/\s/.test(ch)) {
      if (cur) out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

const SSH_SAFE_O = /^(?:BatchMode|ConnectTimeout|StrictHostKeyChecking|UserKnownHostsFile|ServerAliveInterval|ServerAliveCountMax|LogLevel|ConnectionAttempts|IdentitiesOnly|PasswordAuthentication|PreferredAuthentications|Compression|HashKnownHosts|AddKeysToAgent|TCPKeepAlive|CheckHostIP|NumberOfPasswordPrompts|IdentityFile|Port|User)=/i

/**
 * How a command is written for matching `BashOutsideSandbox` rules: `ssh -o BatchMode=yes -p 22 admin@host 'cmd'`
 * → `ssh admin@host 'cmd'` (connection options that don't change what runs are left out). Null: an ssh option that
 * could run something else here (ProxyCommand, LocalCommand, -F config…), so no rule may allow it.
 */
export function ruleForm(c: string): string | null {
  const w = words(c.trim())
  if (w[0] !== 'ssh') return c.trim()
  let user: string | undefined
  let i = 1
  for (; i < w.length; i++) {
    const a = w[i]!
    if (!a.startsWith('-')) break
    if (a === '--') {
      i++
      break
    }
    if (a === '-o' || a.startsWith('-o')) {
      const v = a === '-o' ? w[++i] : a.slice(2)
      if (!v || !SSH_SAFE_O.test(v.replace(/^['"]|['"]$/g, ''))) return null
      const u = /^User=(.+)$/i.exec(v.replace(/^['"]|['"]$/g, ''))
      if (u) user = u[1]
      continue
    }
    if (/^-[pil]$/.test(a)) {
      const v = w[++i]
      if (!v) return null
      if (a === '-l') user = v
      continue
    }
    if (/^-[pi]\S+$/.test(a)) continue
    if (/^-l\S+$/.test(a)) {
      user = a.slice(2)
      continue
    }
    if (/^-[qvTtn46CAa]+$/.test(a)) continue
    return null
  }
  const dest = w[i]
  if (!dest) return null
  const host = user && !dest.includes('@') ? `${user}@${dest}` : dest
  return ['ssh', host, ...w.slice(i + 1)].join(' ')
}

/** a plain output filter at the end of a pipe (reads stdin, writes stdout, touches no file) */
export function isSafeFilter(c: string): boolean {
  const w = words(c.trim())
  const [p, ...rest] = w
  if (!p || hasFileRedirect(c)) return false
  const opts = rest.filter((x) => x.startsWith('-'))
  const args = rest.filter((x) => !x.startsWith('-'))
  switch (p) {
    case 'head':
    case 'tail':
      return args.every((a) => /^\+?\d+[kKmMbB]?$/.test(a)) && !opts.some((o) => /^-[^-]*f|^--follow/.test(o))
    case 'wc':
    case 'uniq':
    case 'cat':
      return args.length === 0
    case 'sort':
      return args.length === 0 && !opts.some((o) => /^-[^-]*o|^--output|^--compress-program/.test(o))
    case 'grep':
    case 'egrep':
    case 'fgrep':
      return args.length <= 1 && !opts.some((o) => /^-[^-]*f|^--file|^-r|^-R|^--recursive|^--dereference-recursive|^-d|^--directories/.test(o))
    default:
      return false
  }
}

/** writes a local file: `> f`, `>> f`, `&> f`, `2> f` (not `2>&1`, not /dev/null) */
export function hasFileRedirect(c: string): boolean {
  let q: string | null = null
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]!
    if (q) {
      if (ch === q) q = null
      continue
    }
    if (ch === "'" || ch === '"') {
      q = ch
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch !== '>') continue
    let j = i + 1
    if (c[j] === '>' || c[j] === '|') j++
    if (c[j] === '&') continue
    while (c[j] === ' ') j++
    const target = /^[^\s;&|)]*/.exec(c.slice(j))?.[0] ?? ''
    if (target !== '/dev/null' && !/^&\d$/.test(target)) return true
  }
  return false
}

/** programs that never get an "always" offer outside the sandbox (they can do anything, or change the system) */
const NO_ALWAYS = new Set([
  'sudo', 'doas', 'su', 'pkexec', 'eval', 'exec', 'source', '.', 'env', 'xargs', 'nohup', 'time', 'nice', 'timeout', 'command', 'builtin',
  'bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'osascript', 'pwsh', 'powershell',
  'rm', 'rmdir', 'shred', 'dd', 'mkfs', 'chmod', 'chown', 'chgrp', 'mv', 'cp', 'ln', 'kill', 'killall', 'pkill',
  'launchctl', 'systemctl', 'service', 'crontab', 'reboot', 'shutdown', 'halt', 'poweroff', 'diskutil', 'security', 'defaults', 'tee',
])
const INTERPRETERS = new Set(['python', 'python3', 'python2', 'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'lua', 'Rscript'])

/** the rule to offer for one command (null: none — see NO_ALWAYS / ruleForm) */
export function ruleFor(c: string): string | null {
  const form = ruleForm(c)
  if (form === null || hasFileRedirect(c)) return null
  const w = words(form)
  const prog = w[0]
  if (!prog || /[=$`(){}<>|;&*?]/.test(prog) || NO_ALWAYS.has(prog.replace(/^.*\//, ''))) return null
  if (prog === 'ssh') return w[1] && !/[$`*?]/.test(w[1]) ? `${OUTSIDE_SANDBOX_RULE}(ssh ${w[1]} *)` : null
  const second = w[1]
  const sub = second && /^[A-Za-z][\w:.@/+-]*$/.test(second) ? second : undefined
  if (!sub && INTERPRETERS.has(prog.replace(/^.*\//, ''))) return null
  return `${OUTSIDE_SANDBOX_RULE}(${sub ? `${prog} ${sub}` : prog} *)`
}

/** does a `BashOutsideSandbox` pattern cover this command (`ssh host *` also covers plain `ssh host`)? */
export function outsideMatches(pattern: string, c: string, match: (p: string, c: string) => boolean): boolean {
  if (hasFileRedirect(c)) return false
  const form = ruleForm(c)
  if (form === null) return false
  const p = pattern.trim()
  return match(p, form) || (/\s\*$/.test(p) && match(p.replace(/\s\*$/, ''), form))
}
