/**
 * INV-2d 「时光倒流」 slice 4: the agent shell's state. A Bash command made only of `cd <dir>` / `export NAME=value` /
 * `unset NAME` (joined by `&&`, `;` or new lines) changes the working directory / environment of the agent's later
 * commands (any other command runs as before and changes nothing). The state lives in `meta.shell`: the folder
 * relative to the chat's folder (never outside it) and, per variable, a short hash — plus the value only when it is
 * not secret-looking. Secret values stay in memory (and are added to output redaction); a rewind / undo puts the
 * folder and the non-secret variables back, never a secret value. Every change is recorded on the checkpoint action
 * of the command that made it, so a rewind knows the state just before any message or step.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { REDACTED, registerSecret } from '../secrets/redact'
import { isSecretVar } from '../secrets/redact-display'
import type { SessionStore } from './store'

export interface ShellVar {
  /** first 16 hex chars of the value's sha256 ('' for an unset variable) */
  hash: string
  /** only for values that do not look secret */
  value?: string
  secret?: true
  /** `unset NAME` of a variable the agent's commands would otherwise inherit */
  unset?: true
}
export interface ShellSnapshot {
  /** relative to the chat's folder ('' = the folder itself) */
  cwd: string
  env: Record<string, ShellVar>
}
export type ShellStatement = { cd: string } | { export: [string, string] } | { unset: string }

export const EMPTY_SHELL: ShellSnapshot = { cwd: '', env: {} }
export const shellHash = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16)
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export { isSecretVar } // INV-3a: lives in secrets/redact-display.ts now

/** words of one simple command, or undefined when it uses anything a static reading can't follow ($, globs, pipes…) */
function words(seg: string): string[] | undefined {
  const out: string[] = []
  let cur = ''
  let has = false
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!
    if (c === "'") {
      const end = seg.indexOf("'", i + 1)
      if (end < 0) return undefined
      cur += seg.slice(i + 1, end)
      has = true
      i = end
    } else if (c === '"') {
      const end = seg.indexOf('"', i + 1)
      if (end < 0) return undefined
      const inner = seg.slice(i + 1, end)
      if (/[$`\\!]/.test(inner)) return undefined
      cur += inner
      has = true
      i = end
    } else if (/\s/.test(c)) {
      if (has) out.push(cur)
      cur = ''
      has = false
    } else if (/[$`\\|&<>(){}*?~!#;[\]]/.test(c)) return undefined
    else {
      cur += c
      has = true
    }
  }
  if (has) out.push(cur)
  return out
}

/** the statements of a state-only command (`cd sub && export A=1`), or undefined for any other command */
export function parseShellStatements(command: string): ShellStatement[] | undefined {
  const segs: string[] = []
  let cur = ''
  let q: string | undefined
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (q) (c === q && (q = undefined), (cur += c))
    else if (c === "'" || c === '"') (q = c), (cur += c)
    else if (c === '\n' || c === ';' || (c === '&' && command[i + 1] === '&')) {
      segs.push(cur)
      cur = ''
      if (c === '&') i++
    } else cur += c
  }
  if (q) return undefined
  segs.push(cur)
  const out: ShellStatement[] = []
  for (const seg of segs) {
    if (!seg.trim()) continue
    const w = words(seg)
    if (!w?.length) return undefined
    if (w[0] === 'cd' && w.length === 2 && w[1] !== '-') out.push({ cd: w[1]! })
    else if (w[0] === 'unset' && w.length > 1 && w.slice(1).every((n) => NAME.test(n))) out.push(...w.slice(1).map((n) => ({ unset: n })))
    else if (w[0] === 'export' && w.length > 1) {
      for (const a of w.slice(1)) {
        const eq = a.indexOf('=')
        if (eq < 1 || !NAME.test(a.slice(0, eq))) return undefined
        out.push({ export: [a.slice(0, eq), a.slice(eq + 1)] })
      }
    } else return undefined
  }
  return out.length ? out : undefined
}

const within = (root: string, p: string) => {
  const r = path.relative(root, p)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

/** run the statements against `snap` (stops at the first failing `cd`, like `&&`); `secrets` keeps secret values in memory */
export function applyShellStatements(snap: ShellSnapshot, stmts: ShellStatement[], root: string, secrets: Map<string, string>): { next: ShellSnapshot; lines: string[]; error?: string } {
  const next: ShellSnapshot = { cwd: snap.cwd, env: { ...snap.env } }
  const lines: string[] = []
  for (const s of stmts) {
    if ('cd' in s) {
      const abs = path.resolve(root, next.cwd, s.cd)
      if (!within(root, abs)) return { next, lines, error: `cd: ${s.cd}: outside this chat's folder (the agent shell stays inside ${root})` }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return { next, lines, error: `cd: ${s.cd}: no such directory` }
      next.cwd = path.relative(root, abs).split(path.sep).join('/')
      lines.push(`Working directory: ${next.cwd || 'the project folder'} (kept for later commands)`)
    } else if ('export' in s) {
      const [name, value] = s.export
      if (isSecretVar(name, value)) {
        secrets.set(name, value)
        registerSecret(value)
        next.env[name] = { hash: shellHash(value), secret: true }
        lines.push(`Set ${name} (secret-looking: the value is kept in memory only and hidden from output)`)
      } else {
        secrets.delete(name)
        next.env[name] = { hash: shellHash(value), value }
        lines.push(`Set ${name}=${value}`)
      }
    } else {
      secrets.delete(s.unset)
      next.env[s.unset] = { hash: '', unset: true }
      lines.push(`Unset ${s.unset}`)
    }
  }
  return { next, lines }
}

export const sameShell = (a: ShellSnapshot, b: ShellSnapshot) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))
const norm = (s: ShellSnapshot) => ({ cwd: s.cwd, env: Object.fromEntries(Object.entries(s.env).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => [k, v.hash + (v.unset ? '!' : '')])) })

/** what changes going from `from` to `to` (values only for non-secret variables) */
export interface ShellChange {
  cwd?: { from: string; to: string }
  env: Array<{ name: string; from?: string; to?: string; secret?: true; /** a secret value that cannot be put back (only its hash was kept) */ lost?: true }>
}
const shown = (v?: ShellVar) => (!v || v.unset ? undefined : v.secret ? undefined : v.value)
export function shellChange(from: ShellSnapshot, to: ShellSnapshot): ShellChange | undefined {
  const out: ShellChange = { env: [] }
  if (from.cwd !== to.cwd) out.cwd = { from: from.cwd, to: to.cwd }
  for (const name of [...new Set([...Object.keys(from.env), ...Object.keys(to.env)])].sort()) {
    const a = from.env[name]
    const b = to.env[name]
    if ((a?.hash ?? '-') === (b?.hash ?? '-') && !!a?.unset === !!b?.unset) continue
    const secret = a?.secret || b?.secret
    out.env.push({ name, ...(shown(a) !== undefined ? { from: shown(a) } : {}), ...(shown(b) !== undefined ? { to: shown(b) } : {}), ...(secret ? { secret: true as const } : {}) })
  }
  return out.cwd || out.env.length ? out : undefined
}

/**
 * Bring the state to `to`: the folder (when it still exists inside the chat's folder) and every non-secret variable;
 * a secret variable the target does not have is unset, one it has is kept only when its value is still in memory
 * with the same hash (otherwise reported `lost` and left as it is). Returns the change actually made.
 */
export function restoreShell(cur: ShellSnapshot, to: ShellSnapshot, root: string, secrets: Map<string, string>): { next: ShellSnapshot; change?: ShellChange } {
  const next: ShellSnapshot = { cwd: cur.cwd, env: { ...cur.env } }
  const abs = path.resolve(root, to.cwd)
  if (within(root, abs) && fs.existsSync(abs)) next.cwd = to.cwd
  for (const name of new Set([...Object.keys(cur.env), ...Object.keys(to.env)])) {
    const b = to.env[name]
    // secret values stay in memory (used only while the stored hash matches), so an undo in this process can bring them back
    if (!b) delete next.env[name]
    else if (!b.secret) next.env[name] = b
    else if (secrets.has(name) && shellHash(secrets.get(name)!) === b.hash) next.env[name] = b
  }
  const change = shellChange(cur, next) ?? { env: [] }
  // a secret the target had whose value is no longer in memory: reported, left as it is
  for (const [name, b] of Object.entries(to.env)) if (b.secret && next.env[name]?.hash !== b.hash) change.env.push({ name, secret: true, lost: true })
  return { next, change: change.cwd || change.env.length ? change : undefined }
}

const SECRETS = new Map<string, Map<string, string>>()
/** a chat's secret variable values (this process only; a rewind / undo in the same process can keep them) */
export function shellSecrets(sessionId: string): Map<string, string> {
  let m = SECRETS.get(sessionId)
  if (!m) SECRETS.set(sessionId, (m = new Map()))
  return m
}

/** the shell state stored for a chat (empty = the chat's folder, inherited environment) */
export const shellOf = (store: SessionStore, id: string): ShellSnapshot => store.get(id)?.meta.shell ?? EMPTY_SHELL

/**
 * The agent shell a chat's tools use: Bash asks it for the folder and variables of each command, and hands it the
 * state-only commands. `record` notes a change on the running message's checkpoint (before / after).
 */
export function createAgentShell(o: { store: SessionStore; id: string; root: string; record?: (command: string, shown: string, before: ShellSnapshot, after: ShellSnapshot) => void }) {
  const secrets = shellSecrets(o.id)
  const snap = () => shellOf(o.store, o.id)
  return {
    secrets,
    snapshot: snap,
    /** absolute folder for the next command (the chat's folder when the recorded one is gone) */
    cwd(): string {
      const abs = path.resolve(o.root, snap().cwd)
      return within(o.root, abs) && fs.existsSync(abs) ? abs : o.root
    },
    /** put the recorded variables on a child environment (secrets only while their value is in memory) */
    applyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
      for (const [k, v] of Object.entries(snap().env)) {
        if (v.unset) delete env[k]
        else if (v.value !== undefined) env[k] = v.value
        else if (secrets.has(k) && shellHash(secrets.get(k)!) === v.hash) env[k] = secrets.get(k)
      }
      return env
    },
    /** a state-only command: apply it and say what changed; undefined = not one (run it normally) */
    run(command: string): { output: string; isError: boolean } | undefined {
      const stmts = parseShellStatements(command)
      if (!stmts) return undefined
      const before = snap()
      const r = applyShellStatements(before, stmts, o.root, secrets)
      if (!sameShell(before, r.next)) {
        o.store.updateMeta(o.id, { shell: r.next })
        // the command as recorded on the checkpoint, without the secret values it set
        let shown = command
        for (const st of stmts) if ('export' in st && st.export[1] && isSecretVar(...st.export)) shown = shown.split(st.export[1]).join(REDACTED)
        o.record?.(command, shown.slice(0, 200), before, r.next)
      }
      const out = [...r.lines, ...(r.error ? [r.error] : [])].join('\n') || '(no change)'
      return { output: out, isError: !!r.error }
    },
  }
}
export type AgentShell = ReturnType<typeof createAgentShell>
