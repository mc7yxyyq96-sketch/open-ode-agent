// `ode evalset`, `ode optimize` and `ode evolve`: thin wrappers over the local server API. A run always shows its
// estimate first and asks before it starts (`--yes` answers for you, `--estimate` only shows it).
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import type { AgentClient } from '@ode/client'
import type { EstimateResponse, OptimizeRun } from '@ode/server'
import type { Command } from './args'

type C<K extends Command['cmd']> = Extract<Command, { cmd: K }>
const out = (s: string) => void process.stdout.write(`${s}\n`)
const usd = (n: number | undefined) => (n === undefined ? 'unknown price' : `$${n.toFixed(n < 1 ? 4 : 2)}`)
const pct = (n: number | undefined) => (n === undefined ? '–' : `${Math.round(n * 100)}%`)

export function estimateText(e: EstimateResponse, what: string): string {
  const x = e.estimate
  return [
    `${what} with ${e.model} on ${e.tasks} task(s)`,
    `  evaluation chats: up to ${x.evalRuns}, other model calls: ~${x.modelCalls}`,
    `  tokens: ~${x.inputTokens.toLocaleString('en-US')} in / ~${x.outputTokens.toLocaleString('en-US')} out`,
    `  estimated cost: ${usd(x.usd)} (budget ${usd(x.maxUsd)})${e.priceUnknown ? ' — the price of this model is unknown, so only the call caps limit the run' : ''}`,
    ...(x.overBudget ? ['  above the budget: raise it with --budget or make the run smaller'] : []),
  ].join('\n')
}

async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true
  if (!process.stdin.isTTY) {
    process.stderr.write('ode: not a terminal; add --yes to confirm the run\n')
    return false
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim())
  } finally {
    rl.close()
  }
}

const model = (m?: string) => {
  if (!m) return {}
  const [provider, ...rest] = m.split('/')
  return { provider, ...(rest.length ? { model: rest.join('/') } : {}) }
}
const localTime = (iso: string) => {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function evalsetCommand(client: AgentClient, c: C<'evalset'>): Promise<number> {
  if (c.action === 'list') {
    const { evalsets } = await client.evalSets()
    if (c.json) return out(JSON.stringify(evalsets)), 0
    if (!evalsets.length) return out('no evaluation sets yet. Create one: ode evalset import tasks.json --name <name>'), 0
    for (const s of evalsets) out(`${s.name}\t${s.tasks} task(s)${s.error ? `\t${s.error}` : ''}`)
    return 0
  }
  if (c.action === 'import') {
    const raw = JSON.parse(fs.readFileSync(path.resolve(c.file!), 'utf8'))
    const s = await client.saveEvalSet(c.name!, raw)
    return out(c.json ? JSON.stringify({ name: s.name, tasks: s.tasks.length }) : `saved ${s.name}: ${s.tasks.length} task(s), encrypted. You can delete ${c.file} now.`), 0
  }
  if (c.action === 'show') {
    const s = await client.evalSet(c.name!)
    if (c.json) return out(JSON.stringify(s)), 0
    for (const t of s.tasks) out(`${t.id}\t${t.prompt.split('\n')[0]!.slice(0, 80)}${t.check ? `\n\tcheck: ${t.check}` : ''}`)
    return 0
  }
  return out((await client.deleteEvalSet(c.name!)).ok ? `deleted ${c.name}` : `no evaluation set ${c.name}`), 0
}

function runText(r: Pick<OptimizeRun, 'id' | 'status' | 'target' | 'seedMean' | 'bestMean' | 'gain' | 'noiseFloor' | 'recommended' | 'spent' | 'error' | 'progress' | 'evalset'>): string {
  const head = `${r.id}  ${r.target.kind}:${r.target.name}  ${r.status}${r.progress ? ` (${r.progress})` : ''}`
  if (r.status === 'running') return head
  const lines = [head, `  evalset ${r.evalset} · current ${pct(r.seedMean)} → best ${pct(r.bestMean ?? r.seedMean)} · spent ${r.spent.calls} chats, ${usd(r.spent.usd)}`]
  if (r.error) lines.push(`  problem: ${r.error}`)
  if (r.status === 'done' || r.status === 'stopped') {
    if (r.bestMean === undefined) lines.push('  nothing better was found; the current text stays')
    else if (r.recommended) lines.push(`  gain ${pct(r.gain)} (noise floor ${pct(r.noiseFloor)}). Apply it: ode optimize approve ${r.id}   ·   or: ode optimize reject ${r.id}`)
    else lines.push(`  gain ${pct(r.gain)} is within the noise floor ${pct(r.noiseFloor)}: not recommended (approve --force to apply anyway)`)
  }
  return lines.join('\n')
}

export async function optimizeCommand(client: AgentClient, c: C<'optimize'>): Promise<number> {
  if (c.action === 'run') {
    const body = { target: c.target, evalset: c.evalset, cwd: path.resolve(c.cwd ?? process.cwd()), ...model(c.model), ...(c.maxCalls ? { maxMetricCalls: c.maxCalls } : {}), ...(c.budget ? { maxUsd: c.budget } : {}) }
    const e = await client.estimateOptimize(body)
    process.stderr.write(`${estimateText(e, `optimize ${c.target}`)}\n  approving the result writes: ${e.target?.file}\n`)
    if (c.estimateOnly) return c.json && out(JSON.stringify(e)), 0
    if (e.estimate.overBudget) return 1
    if (!(await confirm('Start?', c.yes))) return 1
    const started = await client.startOptimize({ ...body, confirm: true })
    let last = ''
    let stop = false
    const onInt = () => void ((stop = true), client.optimizeOp(started.id, 'stop').catch(() => {}))
    process.once('SIGINT', onInt)
    try {
      for (;;) {
        const r = await client.optimizeRun(started.id)
        if (r.status !== 'running') {
          if (c.json) out(JSON.stringify({ ...r, seedText: undefined, bestText: undefined }))
          else out(runText(r))
          return r.status === 'failed' ? 1 : 0
        }
        if (!c.json && r.progress && r.progress !== last) process.stderr.write(`  ${(last = r.progress)}\n`)
        await sleep(stop ? 200 : 1000)
      }
    } finally {
      process.removeListener('SIGINT', onInt)
    }
  }
  if (c.action === 'list') {
    const { runs } = await client.optimizeRuns()
    if (c.json) return out(JSON.stringify(runs)), 0
    if (!runs.length) return out('no optimize runs yet'), 0
    for (const r of runs) out(runText(r))
    return 0
  }
  if (c.action === 'show') {
    const r = await client.optimizeRun(c.id!)
    if (c.json) return out(JSON.stringify(r)), 0
    out(runText(r))
    if (r.bestText) out(`\n--- current\n+++ best\n${r.bestText}`)
    return 0
  }
  const r = await client.optimizeOp(c.id!, c.action, c.force ? { force: true } : {})
  return out(c.json ? JSON.stringify(r) : c.action === 'approve' ? `applied to ${r.applied?.file ?? r.file}. Undo: ode optimize rollback ${r.id}` : `${r.id}: ${r.status}`), 0
}

export async function evolveCommand(client: AgentClient, c: C<'evolve'>): Promise<number> {
  if (c.action === 'run') {
    const body = { evalset: c.evalset, cwd: path.resolve(c.cwd ?? process.cwd()), ...model(c.model), ...(c.rounds ? { rounds: c.rounds } : {}), ...(c.budget ? { maxUsd: c.budget } : {}) }
    const e = await client.estimateEvolve(body)
    process.stderr.write(`${estimateText(e, 'evolve the harness')}\n  works only in ~/.ode/harness-evolve; nothing is used until you adopt it\n`)
    if (c.estimateOnly) return c.json && out(JSON.stringify(e)), 0
    if (e.estimate.overBudget) return 1
    if (!(await confirm('Start?', c.yes))) return 1
    const { run } = await client.startEvolve({ ...body, confirm: true })
    const onInt = () => void client.stopEvolve().catch(() => {})
    process.once('SIGINT', onInt)
    let last = ''
    try {
      for (;;) {
        const ev = await client.evolve()
        const s = ev.status
        if (s && s.run === run && s.state !== 'running') {
          const mine = ev.history.filter((h) => h.run === run).reverse()
          if (c.json) return out(JSON.stringify({ status: s, history: mine })), s.state === 'failed' ? 1 : 0
          for (const h of mine) out(`round ${h.round}  ${h.verdict.padEnd(14)} ΔS ${h.dS >= 0 ? '+' : ''}${h.dS}  ΔC ${h.dC >= 0 ? '+' : ''}${Math.round(h.dC * 100)}%  ${h.component}: ${h.hypothesis}`)
          out(`${s.state} (${s.stop ?? s.error ?? ''}) · accepted ${s.accepted.length} · spent ${s.spent.calls} chats, ${usd(s.spent.usd)}`)
          if (s.accepted.length) out('Review: ode evolve diff <commit> · use it: ode evolve adopt')
          return s.state === 'failed' ? 1 : 0
        }
        const line = s ? `round ${s.round}/${s.rounds} · ${s.phase ?? ''}` : 'starting'
        if (!c.json && line !== last) process.stderr.write(`  ${(last = line)}\n`)
        await sleep(1000)
      }
    } finally {
      process.removeListener('SIGINT', onInt)
    }
  }
  if (c.action === 'stop') return await client.stopEvolve(), out('asked the evolution run to stop'), 0
  if (c.action === 'adopt') {
    const a = await client.adoptHarness(c.commit)
    return out(c.json ? JSON.stringify(a) : `installed ode-harness ${a.version ?? ''} (${a.commit.slice(0, 10)}) as a plugin; new chats use it. Switch back: ode evolve revert`), 0
  }
  if (c.action === 'revert') {
    const r = await client.revertHarness()
    return out(c.json ? JSON.stringify(r) : r.removed ? 'removed the ode-harness plugin (none was installed before)' : `switched back to ${r.restored?.slice(0, 10)}`), 0
  }
  if (c.action === 'reset') return out(`evolve/main is now ${(await client.resetEvolve(c.commit!)).head.slice(0, 10)}`), 0
  if (c.action === 'diff') return out((await client.evolveDiff(c.commit!)).diff), 0
  const ev = await client.evolve()
  if (c.json) return out(JSON.stringify(c.action === 'history' ? ev.history : ev)), 0
  if (c.action === 'history') {
    if (!ev.history.length) return out('nothing tried yet'), 0
    for (const h of ev.history) out(`${localTime(h.at)}  round ${h.round}  ${h.verdict.padEnd(14)} ΔS ${h.dS}  ΔC ${h.dC}  ${h.component}: ${h.hypothesis}`)
    return 0
  }
  out(`repository: ${ev.repo}${ev.exists ? '' : ' (not created yet)'}`)
  if (ev.status) out(`last run: ${ev.status.state}${ev.status.stop ? ` (${ev.status.stop})` : ''} · round ${ev.status.round}/${ev.status.rounds} · accepted ${ev.status.accepted.length}`)
  out(`generations: ${ev.generations.length}${ev.generations[0] ? ` · newest ${ev.generations[0].commit.slice(0, 10)} ${ev.generations[0].subject}` : ''}`)
  out(`in use: ${ev.installed ? `ode-harness ${ev.installed.version ?? ''} (${ev.installed.commit?.slice(0, 10)})` : 'not adopted'}`)
  return 0
}
