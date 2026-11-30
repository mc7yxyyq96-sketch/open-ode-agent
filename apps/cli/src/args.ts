// `ode` argument parsing. Pure (unit-tested): no process access.

export type Command =
  | { cmd: 'help' }
  | { cmd: 'version' }
  | { cmd: 'policy'; json: boolean }
  | { cmd: 'serve'; port: number }
  | { cmd: 'run'; prompt: string; cwd?: string; model?: string; mode: 'plan' | 'default' | 'acceptEdits'; json: boolean }
  | { cmd: 'proxy'; action: 'run' | 'on' | 'off' | 'status'; port?: number; anthropic?: boolean; restore?: boolean; json: boolean }
  | { cmd: 'evalset'; action: 'list' | 'import' | 'show' | 'rm'; name?: string; file?: string; json: boolean }
  | { cmd: 'optimize'; action: 'run'; target: string; evalset: string; cwd?: string; model?: string; maxCalls?: number; budget?: number; yes: boolean; estimateOnly: boolean; json: boolean }
  | { cmd: 'optimize'; action: 'list' | 'show' | 'approve' | 'reject' | 'rollback' | 'stop'; id?: string; force: boolean; json: boolean }
  | { cmd: 'evolve'; action: 'run'; evalset: string; cwd?: string; model?: string; rounds?: number; budget?: number; yes: boolean; estimateOnly: boolean; json: boolean }
  | { cmd: 'evolve'; action: 'status' | 'stop' | 'adopt' | 'revert' | 'history' | 'reset' | 'diff'; commit?: string; json: boolean }
  | { cmd: 'error'; message: string }

const RUN_MODES = ['plan', 'default', 'acceptEdits'] as const

export function parseArgs(argv: readonly string[]): Command {
  const [first, ...rest] = argv
  if (!first || first === 'help' || first === '--help' || first === '-h') return { cmd: 'help' }
  if (first === 'version' || first === '--version' || first === '-v') return { cmd: 'version' }
  const flags = new Map<string, string | true>()
  const positional: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    if (a === '--') {
      positional.push(...rest.slice(i + 1))
      break
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1))
      else if (['port', 'cwd', 'model', 'mode', 'target', 'evalset', 'name', 'max-calls', 'budget', 'rounds'].includes(a.slice(2))) {
        const v = rest[i + 1]
        if (v === undefined) return { cmd: 'error', message: `${a} needs a value` }
        flags.set(a.slice(2), v)
        i++
      } else flags.set(a.slice(2), true)
    } else positional.push(a)
  }
  const str = (k: string) => (typeof flags.get(k) === 'string' ? (flags.get(k) as string) : undefined)
  if (first === 'policy') return { cmd: 'policy', json: flags.get('json') === true }
  if (first === 'serve') {
    const p = str('port')
    const port = p === undefined ? 0 : Number(p)
    if (!Number.isInteger(port) || port < 0 || port > 65535) return { cmd: 'error', message: '--port must be 0–65535' }
    return { cmd: 'serve', port }
  }
  if (first === 'proxy') {
    const action = (positional[0] ?? 'run') as 'run' | 'on' | 'off' | 'status'
    if (!['run', 'on', 'off', 'status'].includes(action)) return { cmd: 'error', message: 'ode proxy takes on, off, status or nothing (run it)' }
    const p = str('port')
    const port = p === undefined ? undefined : Number(p)
    if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) return { cmd: 'error', message: '--port must be 1024–65535' }
    return {
      cmd: 'proxy',
      action,
      ...(port !== undefined ? { port } : {}),
      ...(flags.get('anthropic') === true ? { anthropic: true } : {}),
      ...(flags.get('keep-placeholders') === true ? { restore: false } : {}),
      json: flags.get('json') === true,
    }
  }
  const num = (k: string, int: boolean): number | undefined | 'bad' => {
    const v = str(k)
    if (v === undefined) return undefined
    const n = Number(v)
    return Number.isFinite(n) && n > 0 && (!int || Number.isInteger(n)) ? n : 'bad'
  }
  const json = flags.get('json') === true
  if (first === 'evalset') {
    const action = (positional[0] ?? 'list') as 'list' | 'import' | 'show' | 'rm'
    if (!['list', 'import', 'show', 'rm'].includes(action)) return { cmd: 'error', message: 'ode evalset takes list, import <file.json> --name <name>, show <name> or rm <name>' }
    if (action === 'import') {
      const file = positional[1]
      const name = str('name')
      if (!file || !name) return { cmd: 'error', message: 'ode evalset import <file.json> --name <name>' }
      return { cmd: 'evalset', action, file, name, json }
    }
    if (action !== 'list' && !positional[1]) return { cmd: 'error', message: `ode evalset ${action} <name>` }
    return { cmd: 'evalset', action, ...(positional[1] ? { name: positional[1] } : {}), json }
  }
  if (first === 'optimize') {
    const sub = positional[0]
    if (sub && ['list', 'show', 'approve', 'reject', 'rollback', 'stop'].includes(sub)) {
      if (sub !== 'list' && !positional[1]) return { cmd: 'error', message: `ode optimize ${sub} <run id>` }
      return { cmd: 'optimize', action: sub as 'list', ...(positional[1] ? { id: positional[1] } : {}), force: flags.get('force') === true, json }
    }
    if (sub) return { cmd: 'error', message: `unknown: ode optimize ${sub}` }
    const target = str('target')
    const evalset = str('evalset')
    if (!target || !evalset) return { cmd: 'error', message: 'ode optimize --target skill:<name>|role:<name> --evalset <name>' }
    const maxCalls = num('max-calls', true)
    const budget = num('budget', false)
    if (maxCalls === 'bad') return { cmd: 'error', message: '--max-calls must be a whole number above 0' }
    if (budget === 'bad') return { cmd: 'error', message: '--budget must be a number of USD above 0' }
    return { cmd: 'optimize', action: 'run', target, evalset, ...(str('cwd') ? { cwd: str('cwd') } : {}), ...(str('model') ? { model: str('model') } : {}), ...(maxCalls ? { maxCalls } : {}), ...(budget ? { budget } : {}), yes: flags.get('yes') === true, estimateOnly: flags.get('estimate') === true, json }
  }
  if (first === 'evolve') {
    const sub = positional[0] ?? 'status'
    if (sub === 'run') {
      const evalset = str('evalset')
      if (!evalset) return { cmd: 'error', message: 'ode evolve run --evalset <name>' }
      const rounds = num('rounds', true)
      const budget = num('budget', false)
      if (rounds === 'bad') return { cmd: 'error', message: '--rounds must be a whole number above 0' }
      if (budget === 'bad') return { cmd: 'error', message: '--budget must be a number of USD above 0' }
      return { cmd: 'evolve', action: 'run', evalset, ...(str('cwd') ? { cwd: str('cwd') } : {}), ...(str('model') ? { model: str('model') } : {}), ...(rounds ? { rounds } : {}), ...(budget ? { budget } : {}), yes: flags.get('yes') === true, estimateOnly: flags.get('estimate') === true, json }
    }
    if (!['status', 'stop', 'adopt', 'revert', 'history', 'reset', 'diff'].includes(sub)) return { cmd: 'error', message: 'ode evolve takes run, status, history, diff <commit>, adopt [commit], revert, reset <commit> or stop' }
    if ((sub === 'reset' || sub === 'diff') && !positional[1]) return { cmd: 'error', message: `ode evolve ${sub} <commit>` }
    return { cmd: 'evolve', action: sub as 'status', ...(positional[1] ? { commit: positional[1] } : {}), json }
  }
  if (first === 'run') {
    const prompt = positional.join(' ').trim()
    if (!prompt) return { cmd: 'error', message: 'ode run needs a task, e.g. ode run "explain src/index.ts"' }
    const mode = (str('mode') ?? 'plan') as (typeof RUN_MODES)[number]
    if (!RUN_MODES.includes(mode)) return { cmd: 'error', message: `--mode must be one of ${RUN_MODES.join(', ')}` }
    return { cmd: 'run', prompt, ...(str('cwd') ? { cwd: str('cwd') } : {}), ...(str('model') ? { model: str('model') } : {}), mode, json: flags.get('json') === true }
  }
  return { cmd: 'error', message: `unknown command “${first}”. Try ode help` }
}

export const HELP = `Open Ode Agent — a local-first coding agent

Usage:
  ode run "<task>" [--cwd <dir>] [--model <provider/model>] [--mode plan|default|acceptEdits] [--json]
      Run one task headless and print the answer. Default mode is plan (read-only);
      anything that needs an approval is refused, since nobody is there to answer.
  ode serve [--port <n>]
      Start the local agent server on 127.0.0.1 and print its URL and token as one JSON line.
  ode proxy on [--port <n>] [--anthropic] [--keep-placeholders] | off | status [--json]
      Switch the local masking model proxy on or off (off by default), or show it.
  ode proxy [--json]
      Run it in the foreground: an OpenAI-compatible endpoint on 127.0.0.1 for local tools
      (GEPA, OpenEvolve…). Prompts are masked before they go to your configured provider,
      the outbound allowlist applies, and every request needs the random token it prints.
  ode evalset list | import <file.json> --name <name> | show <name> | rm <name>
      Evaluation sets for optimize / evolve: [{"prompt": "...", "check": "pnpm test"}], stored encrypted.
  ode optimize --target skill:<name>|role:<name> --evalset <name> [--cwd <git repo>] [--model <p/m>]
               [--max-calls <n>] [--budget <usd>] [--estimate] [--yes]
      GEPA-style offline optimization of one skill or sub-agent role. Shows the estimated calls and
      cost first and asks before it runs. Each task runs as a headless chat in a throwaway worktree,
      commands sandboxed with the network off. The result waits for you:
  ode optimize list | show <id> | approve <id> [--force] | reject <id> | rollback <id> | stop <id>
  ode evolve run --evalset <name> [--cwd <git repo>] [--model <p/m>] [--rounds <n>] [--budget <usd>] [--estimate] [--yes]
      Experimental: evolve the harness (skills + sub-agent roles) in ~/.ode/harness-evolve, a local git
      repository that is never pushed. Small edits, each with a hypothesis, kept only above the noise floor.
  ode evolve status | history | diff <commit> | adopt [commit] | revert | reset <commit> | stop
      Nothing evolved is used until you adopt it as a plugin version; revert switches back.
  ode policy [--json]
      Show the enterprise / intranet policy in effect: outbound allowlist, masking, local encryption.
  ode version
  ode help

Environment:
  ODE_HOME            data folder (default ~/.ode)
  ODE_ENTERPRISE=1    turn intranet mode on for this process
  ODE_MANAGED_POLICY  path of the administrator's managed policy file
  ODE_DATA_KEY        key for encrypting local data (base64, 32 bytes) when no OS keychain is used
`
