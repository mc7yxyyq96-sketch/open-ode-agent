/**
 * Built-in safety checks for a bash command line: these ask every time, whatever the mode (deny rules still win).
 *
 * The engine used to look at the first word of each command only (`sudo …`, `rm -rf …`, `git push --force`), so the
 * same thing written another way ran without a question in Auto: `command rm -rf ~`, `FOO=1 sudo ls`,
 * `bash -c 'rm -rf ~'`, `xargs rm -rf`, `rm -r ~/x`, `echo x > ~/.zshrc`. This module reads a command the way the
 * shell will: `VAR=value`, wrappers (`env`, `command`, `nohup`, `time`, `timeout 5`…) and keywords in front are
 * looked through, and the script given to `sh -c` / `eval` / `ssh host`, the command `xargs` / `find -exec` runs and
 * inline code (`python -c`, `node -e`) are checked as well. A redirection or `tee` to a file outside the chat's
 * folder asks too.
 *
 * What counts as dangerous is the list `dangerAnywhere()` (outside-sandbox.ts) uses for commands that leave the
 * sandbox. That function scans the whole text, quotes included — right there, where quoted text runs on another
 * machine, but here it would ask for `git commit -m "fix sudo"` or `grep "rm -rf" src`. So this module only looks at
 * command positions, and calls `dangerAnywhere()` itself only for text it cannot split into commands: inline code and
 * a script that does not parse. (A mention of `sudo` inside `python -c "…"` therefore asks; that is the price.)
 *
 * It is a question for the obvious spellings, not a boundary. A variable as the command name, a script file, text
 * piped into a shell, `git clean`, `find -delete`, `cp` / `mv` to another folder: none of these is seen here.
 * Confining what a command can write is the OS sandbox's job.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shellWords } from './outbound'
import { dangerAnywhere, type BashDangerWhy } from './outside-sandbox'

export interface BashSafetyOptions {
  /** the chat's folder, absolute */
  workspace: string
  /** the folder the command starts in (the agent shell's `cd`), absolute; default the workspace */
  start?: string
  /** false: the command runs on another machine (a bot's SSH server), where this computer's folders mean nothing */
  local?: boolean
  home?: string
  platform?: NodeJS.Platform
  /** split a script into its commands; null when it does not parse */
  split: (script: string) => string[] | null
}

interface Ctx extends BashSafetyOptions {
  home: string
  local: boolean
  paths: path.PlatformPath
  /** the workspace with symbolic links resolved (a command may name either spelling) */
  real: string
  /** the folder relative paths are read from now; undefined after a `cd` whose target is only known when it runs */
  dir: string | undefined
}

const MAX_DEPTH = 4
const UNPARSED = 'command could not be parsed safely'
const danger = (why: BashDangerWhy): string => `dangerous command: ${why}`

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
/** shell words that stand in front of a command without being one */
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish'])
const DOWNLOADERS = new Set(['curl', 'wget'])
/** a program and the flag that is followed by code to run (not by a file) */
const INLINE: Array<[RegExp, RegExp]> = [
  [/^python[\d.]*$/, /^-[A-Za-z]*c$/],
  [/^(?:node|nodejs|bun|deno)$/, /^(?:-e|-p|-pe|--eval|--print)$/],
  [/^perl[\d.]*$/, /^-[A-Za-z0-9]*[eE]$/],
  [/^(?:ruby|lua|osascript)$/, /^-e$/],
  [/^php[\d.]*$/, /^-r$/],
]
/** `sh -c "$(curl …)"`: the download is the script */
const RUNS_DOWNLOAD = /^\s*(?:\$\(\s*(?:curl|wget)\b[\s\S]*\)|`\s*(?:curl|wget)\b[^`]*`)\s*$/
/** `:(){ :|:& };:` under any name: a function that pipes itself into itself in the background, then is called */
const FORK_BOMB = /([\w:.]+)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;\s*\1/
const RAW_DISK = /^\/dev\/(?:r?disk|sd|hd|vd|xvd|nvme|mmcblk)/

const base = (word: string): string => word.replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.exe$/, '')

/** index of the first word after a wrapper's own options (`valued`: options followed by a value) */
function afterOptions(w: string[], valued?: RegExp): number {
  let i = 1
  while (i < w.length) {
    const a = w[i]!
    if (a === '--') return i + 1
    if (a === '-' || !a.startsWith('-')) break
    i += valued?.test(a) ? 2 : 1
  }
  return i
}

/** where the wrapped command starts in `w` (w[0] is the wrapper); undefined: this spelling runs nothing (`command -v x`) */
const WRAPPERS: Record<string, (w: string[]) => number | undefined> = {
  env: (w) => {
    let i = afterOptions(w, /^-(?:u|C)$/)
    while (i < w.length && ASSIGN.test(w[i]!)) i++
    return i
  },
  command: (w) => (w.slice(1).some((a) => /^-[A-Za-z]*[vV]/.test(a)) ? undefined : afterOptions(w)),
  exec: (w) => afterOptions(w, /^-a$/),
  builtin: () => 1,
  nohup: () => 1,
  chronic: () => 1,
  setsid: (w) => afterOptions(w),
  time: (w) => afterOptions(w, /^-(?:o|f)$/),
  nice: (w) => afterOptions(w, /^-n$/),
  ionice: (w) => afterOptions(w, /^-(?:c|n|p)$/),
  stdbuf: (w) => afterOptions(w, /^-(?:i|o|e)$/),
  // timeout [options] DURATION command
  timeout: (w) => afterOptions(w, /^-(?:s|k)$/) + 1,
}

/**
 * The words of the command that really runs: `FOO=1 nohup env X=2 command rm -rf x` → `rm -rf x`.
 * Undefined when nothing runs (`command -v sudo` only looks the name up).
 */
export function realWords(words: string[]): string[] | undefined {
  let w = words
  for (let guard = 0; guard < 16 && w.length; guard++) {
    const first = w[0]!
    if (ASSIGN.test(first) || KEYWORDS.has(first)) {
      w = w.slice(1)
      continue
    }
    const skip = WRAPPERS[base(first)]
    if (!skip) break
    const n = skip(w)
    if (n === undefined) return undefined
    w = w.slice(n)
  }
  return w
}

/** `git [-C dir] [-c k=v] push … --force | -f | --force-with-lease | +ref` */
function gitForcePush(w: string[]): boolean {
  let i = 1
  for (; i < w.length; i++) {
    const a = w[i]!
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path') i++
    else if (!a.startsWith('-')) break
  }
  if (w[i] !== 'push') return false
  return w.slice(i + 1).some((a) => a === '--force' || /^--force-with-lease(?:=|$)/.test(a) || /^-[A-Za-z]*f[A-Za-z]*$/.test(a) || /^\+./.test(a))
}

function rmDanger(args: string[]): string | null {
  let recursive = false
  let force = false
  for (const a of args) {
    if (a === '--') break
    if (a === '--recursive') recursive = true
    else if (a === '--force') force = true
    else if (/^-[A-Za-z]+$/.test(a)) {
      if (/[rR]/.test(a)) recursive = true
      if (a.includes('f')) force = true
    }
  }
  if (!recursive) return null
  return force ? danger('recursive force delete (rm -rf)') : danger('recursive delete (rm -r)')
}

const inside = (P: path.PlatformPath, root: string, p: string): boolean => {
  const rel = P.relative(root, p)
  return rel === '' || (!rel.startsWith('..') && !P.isAbsolute(rel))
}

/** scratch space every tool writes to: not a write to someone's files */
function isTemp(ctx: Ctx, p: string): boolean {
  const roots = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders', os.tmpdir()]
  const fold = (s: string) => (ctx.platform === 'win32' ? s.toLowerCase() : s)
  return roots.some((r) => inside(ctx.paths, fold(r), fold(p)))
}

/**
 * Where a path typed in a command points, without running anything (quotes are kept on `typed`, so `'~/x'` is not
 * the home folder). Undefined when only running the command would tell: a variable, a pattern, a command
 * substitution, a `cd` that could not be followed.
 */
function readPath(typed: string, ctx: Ctx): { abs: string; shown: string } | { elsewhere: true; shown: string } | undefined {
  const word = shellWords(typed)[0] ?? ''
  if (!word) return undefined
  const P = ctx.paths
  let p = word
  if (!/^'[^']*'$/.test(typed)) {
    const home = /^(?:\$HOME|\$\{HOME\})(?=\/|$)/.exec(p)
    if (home) p = ctx.home + p.slice(home[0].length)
    else if (typed.startsWith('~')) {
      // `~name/…` is another account's home; `~+`, `~-` are only known when it runs
      if (/^~[A-Za-z_][\w.-]*(?:\/|$)/.test(p)) return { elsewhere: true, shown: word }
      if (!/^~(?:\/|$)/.test(p)) return undefined
      p = ctx.home + p.slice(1)
    }
    if (/[$`*?[\]{}]/.test(p)) return undefined
  }
  if (ctx.platform === 'win32' && p.startsWith('/')) {
    // Git Bash: /c/Users/me is C:\Users\me; /dev and /tmp are its own; any other /… path is inside its install folder
    const drive = /^\/([A-Za-z])(?:\/|$)/.exec(p)
    if (!drive) return /^\/(?:dev|tmp)(?:\/|$)/.test(p) ? { abs: path.posix.normalize(p), shown: word } : undefined
    p = `${drive[1]!.toUpperCase()}:\\${p.slice(3)}`
  }
  if (P.isAbsolute(p)) return { abs: P.normalize(p), shown: word }
  return ctx.dir === undefined ? undefined : { abs: P.resolve(ctx.dir, p), shown: word }
}

/** why writing this path needs a question, or null */
function outsideWrite(typed: string, ctx: Ctx): string | null {
  const r = readPath(typed, ctx)
  if (!r) return null
  if ('elsewhere' in r) return ctx.local ? `writes outside the workspace (${r.shown})` : null
  if (r.abs.startsWith('/dev/')) return RAW_DISK.test(r.abs) ? danger('raw disk operation') : null
  if (!ctx.local || inside(ctx.paths, ctx.workspace, r.abs) || inside(ctx.paths, ctx.real, r.abs) || isTemp(ctx, r.abs)) return null
  return `writes outside the workspace (${r.shown})`
}

/** the files a command's redirections write, as typed: `> f`, `>> f`, `>| f`, `&> f`, `2> f` (not `2>&1`, `>&-`) */
export function redirectTargets(c: string): string[] {
  const out: string[] = []
  let q: '"' | "'" | null = null
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]!
    if (q) {
      if (ch === q) q = null
      else if (ch === '\\' && q === '"') i++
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
    const dup = c[j] === '&'
    if (dup) j++
    while (c[j] === ' ' || c[j] === '\t') j++
    let word = ''
    let wq: string | null = null
    let k = j
    for (; k < c.length; k++) {
      const d = c[k]!
      if (wq) {
        word += d
        if (d === wq) wq = null
        else if (d === '\\' && wq === '"' && k + 1 < c.length) word += c[++k]
        continue
      }
      if (d === "'" || d === '"') {
        wq = d
        word += d
        continue
      }
      if (d === '\\' && k + 1 < c.length) {
        word += d + c[++k]
        continue
      }
      if (/[\s;&|<>()]/.test(d)) break
      word += d
    }
    // `2>&1` / `>&-` copy or close a descriptor; `>(…)` is a process, not a file
    if (word && !(dup && /^(?:\d+|-)$/.test(word))) out.push(word)
    i = Math.max(i, k - 1)
  }
  return out
}

/** `cd dir` / `pushd dir`: where it goes ('?' when only running it would tell); undefined: not a cd */
function cdTarget(c: string, w: string[], home: string): string | undefined {
  if (w[0] !== 'cd' && w[0] !== 'pushd' && w[0] !== 'popd') return undefined
  if (w[0] === 'popd') return '?'
  const args = w.slice(1).filter((a) => a !== '-P' && a !== '-L' && a !== '-e' && a !== '--')
  if (!args.length) return w[0] === 'cd' ? home : '?'
  if (args.length > 1 || args[0] === '-' || /[$`*?[]/.test(c)) return '?'
  const to = args[0]!
  if (to === '~' || to.startsWith('~/')) return /['"]/.test(c) ? '?' : home + to.slice(1)
  return to.startsWith('~') ? '?' : to
}

/** a shell that takes its script from the pipe: `sh`, `bash -s -- arg`, `sh -`; not `sh file`, `sh -c '…'`, `sh <<EOF` */
function readsPipe(w: string[]): boolean {
  let file = false
  let stdin = false
  for (let i = 1; i < w.length; i++) {
    const a = w[i]!
    if (/^\d*<|^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return false
    if (/^\d*>|^&>/.test(a)) {
      // a bare operator is followed by its file
      if (/^\d*>>?$|^&>>?$/.test(a)) i++
    } else if (a === '--') break
    else if (/^[-+][oO]$/.test(a)) i++
    else if (/^-[A-Za-z]*s[A-Za-z]*$/.test(a)) stdin = true
    else if (a !== '-' && !a.startsWith('-')) file = true
  }
  return stdin || !file
}

/** a script given to a shell (`sh -c`, `eval`, `ssh host …`): its commands are commands too */
function script(text: string, ctx: Ctx, depth: number): string | null {
  if (depth > MAX_DEPTH) return UNPARSED
  if (RUNS_DOWNLOAD.test(text)) return danger('pipes a download into a shell')
  const subs = ctx.split(text)
  if (subs === null) return dangerAnywhere(text) ?? UNPARSED
  return line(text, subs, ctx, depth)
}

/** the command `find … -exec CMD ;` / `-execdir` / `-ok` runs, once per flag */
function findExec(args: string[]): string[][] {
  const out: string[][] = []
  for (let i = 0; i < args.length; i++) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[i]!)) continue
    const inner: string[] = []
    for (i++; i < args.length && args[i] !== ';' && args[i] !== '+'; i++) inner.push(args[i]!)
    if (inner.length) out.push(inner)
  }
  return out
}

const xargsCommand = (w: string[]): string[] => w.slice(afterOptions(w, /^-[IJnPLsdEaRS]$/))

/** one simple command, as its real words (quotes already removed) */
function classify(w: string[], ctx: Ctx, depth: number): string | null {
  if (!w.length) return null
  if (depth > MAX_DEPTH) return UNPARSED
  const prog = base(w[0]!)
  const args = w.slice(1)
  if (prog === 'sudo' || prog === 'doas' || prog === 'pkexec') return danger('uses sudo')
  if (prog === 'su') return danger('switches user (su)')
  if (prog === 'dd' || /^mkfs(?:\.|$)/.test(prog)) return danger('raw disk operation')
  if (prog === 'shutdown' || prog === 'reboot' || prog === 'halt' || prog === 'poweroff' || (prog === 'init' && /^[06]$/.test(args[0] ?? ''))) return danger('shuts down or restarts the computer')
  if (prog === 'git') return gitForcePush(w) ? danger('force push') : null
  if (prog === 'rm') return rmDanger(args)
  if (prog === 'chmod' || prog === 'chown' || prog === 'chgrp') {
    const recursive = args.some((a) => a === '--recursive' || /^-[A-Za-z]*R[A-Za-z]*$/.test(a))
    return recursive && args.some((a) => a === '/' || a === '/*') ? danger('changes permissions of /') : null
  }

  // a command that runs another command
  if (prog === 'xargs') return classify(realWords(xargsCommand(w)) ?? [], ctx, depth + 1)
  if (prog === 'find') {
    for (const inner of findExec(args)) {
      const why = classify(realWords(inner) ?? [], ctx, depth + 1)
      if (why) return why
    }
    return null
  }
  if (SHELLS.has(prog)) {
    const c = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
    return c >= 0 && args[c + 1] !== undefined ? script(args[c + 1]!, ctx, depth + 1) : null
  }
  if (prog === 'eval') return script(args.join(' '), ctx, depth + 1)
  if (prog === 'ssh') {
    let i = 0
    for (; i < args.length; i++) {
      const a = args[i]!
      if (a === '--') {
        i++
        break
      }
      if (!a.startsWith('-')) break
      if (/^-[bcDEeFIiJLlmOopQRSWw]$/.test(a)) i++
    }
    // what follows the host runs over there: the same list applies, this computer's folders do not
    const remote = args.slice(i + 1)
    return remote.length ? script(remote.join(' '), { ...ctx, local: false, dir: undefined }, depth + 1) : null
  }
  for (const [name, flag] of INLINE) {
    if (!name.test(prog)) continue
    for (let i = 0; i < args.length - 1; i++) {
      // code in another language cannot be split into commands: only a scan of its text is possible
      const why = flag.test(args[i]!) ? dangerAnywhere(args[i + 1]!) : null
      if (why) return why
    }
    return null
  }
  if (prog === 'tee') {
    for (const a of args) {
      const why = a.startsWith('-') ? null : outsideWrite(a, ctx)
      if (why) return why
    }
  }
  return null
}

/** the commands of one line, in order (a `cd` moves where the next ones write) */
function line(text: string, subs: string[], ctx: Ctx, depth: number): string | null {
  if (FORK_BOMB.test(text)) return danger('fork bomb')
  let dir = ctx.dir
  let downloaded = false
  for (const c of subs) {
    const w = realWords(shellWords(c))
    const cd = w && ctx.local ? cdTarget(c, w, ctx.home) : undefined
    if (cd !== undefined) {
      // a subshell's `cd` is followed too; then a relative file after it is read from the wrong folder (it asks or not by mistake)
      dir = cd === '?' || dir === undefined ? undefined : ctx.paths.resolve(dir, cd)
      continue
    }
    const here: Ctx = { ...ctx, dir }
    for (const target of redirectTargets(c)) {
      const why = outsideWrite(target, here)
      if (why) return why
    }
    if (/(^|\s)(?:cat|less|more|head|tail|source|\.)\s+\S*\.env\b/.test(c)) return 'reads a possible secret file (.env)'
    if (!w?.length) continue
    const prog = base(w[0]!)
    if (DOWNLOADERS.has(prog)) downloaded = true
    else if (downloaded && SHELLS.has(prog) && readsPipe(w)) return danger('pipes a download into a shell')
    const why = classify(w, here, depth)
    if (why) return why
  }
  return null
}

/**
 * Why this bash command line needs the user's OK whatever the mode, or null. `subs` are its commands as the engine
 * split them (command substitutions and scripts fed to a shell through a here-document included).
 */
export function bashSafety(command: string, subs: string[], o: BashSafetyOptions): string | null {
  const platform = o.platform ?? process.platform
  const paths = platform === 'win32' ? path.win32 : path.posix
  let real = o.workspace
  try {
    real = fs.realpathSync(o.workspace)
  } catch {
    // the folder is gone or unreadable: the spelling we were given is all there is
  }
  const local = o.local !== false
  return line(command, subs, { ...o, home: o.home ?? os.homedir(), platform, paths, real, local, dir: local ? (o.start ?? o.workspace) : undefined }, 0)
}

/**
 * The commands a line runs through another command: the script of `sh -c` / `eval`, what `xargs` / `find -exec`
 * start. Deny and ask rules also look at these, so `bash -c 'git push'` meets `Bash(git push*)`.
 * Allow rules never do: they cover a command as it is written.
 */
export function innerCommands(subs: string[], split: (script: string) => string[] | null, depth = 0): string[] {
  const out: string[] = []
  if (depth > MAX_DEPTH) return out
  const add = (cmds: string[] | null) => {
    if (cmds?.length) out.push(...cmds, ...innerCommands(cmds, split, depth + 1))
  }
  for (const c of subs) {
    const w = realWords(shellWords(c))
    if (!w?.length) continue
    const prog = base(w[0]!)
    const args = w.slice(1)
    if (SHELLS.has(prog)) {
      const i = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
      if (i >= 0 && args[i + 1] !== undefined) add(split(args[i + 1]!))
    } else if (prog === 'eval') add(split(args.join(' ')))
    else if (prog === 'xargs') add([xargsCommand(w).join(' ')].filter(Boolean))
    else if (prog === 'find') add(findExec(args).map((inner) => inner.join(' ')))
  }
  return out
}
