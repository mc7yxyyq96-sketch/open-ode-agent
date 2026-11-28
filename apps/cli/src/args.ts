// `ode` argument parsing. Pure (unit-tested): no process access.

export type Command =
  | { cmd: 'help' }
  | { cmd: 'version' }
  | { cmd: 'policy'; json: boolean }
  | { cmd: 'serve'; port: number }
  | { cmd: 'run'; prompt: string; cwd?: string; model?: string; mode: 'plan' | 'default' | 'acceptEdits'; json: boolean }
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
      else if (['port', 'cwd', 'model', 'mode'].includes(a.slice(2))) {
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
