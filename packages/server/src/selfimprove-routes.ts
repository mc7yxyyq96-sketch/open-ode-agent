// `ode optimize` (P2, GEPA-style) and harness evolution (P3, RRSI / Harness²-style) over the API. Both are on by default,
// but a run starts only with `confirm: true` after the estimate was shown, within its budget, and its result is applied
// only by an explicit approve / adopt call from the user (the agent has no tool for any of this).
import {
  adoptHarness,
  approveRun,
  assertFeatureOn,
  BudgetMeter,
  checkTargetText,
  connectionIdOf,
  createModel,
  criticReasons,
  dataCipher,
  defaultModelFor,
  deleteEvalSet,
  EgressBlockedError,
  estimateEvolve,
  estimateOptimize,
  EVOLVE_DEFAULTS,
  evolveDir,
  evolveSettings,
  finishRun,
  generations,
  git,
  installedHarness,
  isConnectionProvider,
  listEvalSets,
  listRuns,
  loadEnterprisePolicy,
  loadEvalSet,
  loadRun,
  loadSettings,
  MAX_BUDGET_USD,
  newRun,
  optimizeSettings,
  parseTarget,
  proposeEdits,
  readAdoptions,
  readEvolveStatus,
  readHistory,
  readSettingsText,
  reflectOnce,
  rejectRun,
  requestStop,
  resetTo,
  resolveTarget,
  revertHarness,
  rollbackRun,
  runEvolve,
  runGepa,
  saveEvalSet,
  saveRun,
  SelfImproveError,
  settleStaleRuns,
  shortId,
  usageCostUSD,
  writeSettingsJson,
  listConnections,
  type EnterpriseRuntime,
  type EvalTask,
  type ModelOptions,
  type OptimizeRun,
  type ProviderId,
  type ResolvedConnection,
  type TaskResult,
} from '@ode/core'
import fs from 'node:fs'
import path from 'node:path'
import type { Context, Hono } from 'hono'
import { worktreeEvaluator, type InProcess, type Overlay } from './headless-eval'
import type { EstimateResponse, EvolveBody, EvolveResponse, OptimizeBody, OptimizeRunSummary, SelfImprovePutBody, SelfImproveResponse } from './protocol-selfimprove'

export interface SelfImproveDeps {
  home: string
  env: NodeJS.ProcessEnv
  makeModel: typeof createModel
  modelOptions: Partial<ModelOptions> | undefined
  modelEnv: () => NodeJS.ProcessEnv
  resolveConnection: (id: string) => ResolvedConnection | undefined
  defaultProvider: () => ProviderId | undefined
  enterprise: () => EnterpriseRuntime | undefined
  inProcess: InProcess
  /** tests: replaces the worktree evaluator */
  evaluator?: (overlay: Overlay, task: EvalTask) => Promise<TaskResult>
}

const CODES: Record<SelfImproveError['code'], number> = { off: 403, locked: 403, 'over-budget': 402, confirm: 428, 'no-encryption': 409, 'bad-input': 400, 'not-found': 404, busy: 409, state: 409, sandbox: 409, unsafe: 409 }

function fail(c: Context, e: unknown) {
  if (e instanceof SelfImproveError) return c.json({ error: e.message, code: e.code }, CODES[e.code] as 400)
  if (e instanceof EgressBlockedError) return c.json({ error: 'The model endpoint is not on the outbound allowlist.', code: 'blocked' }, 403)
  return c.json({ error: String((e as Error)?.message ?? e).slice(0, 300) }, 500)
}

const summary = (r: OptimizeRun): OptimizeRunSummary => {
  const { seedText: _s, bestText: _b, applied, ...rest } = r
  return { ...rest, ...(applied ? { applied: { at: applied.at, file: applied.file } } : {}) }
}

export function selfImproveRoutes(app: Hono, d: SelfImproveDeps): { close(): Promise<void> } {
  const policy = () => d.enterprise()?.policy ?? loadEnterprisePolicy({ env: d.env, home: d.home })
  const settings = () => loadSettings(d.home, d.home)
  const opt = () => optimizeSettings(settings(), policy())
  const evo = () => evolveSettings(settings(), policy())
  const optRuns = new Map<string, AbortController>()
  let evoRun: { ctl: AbortController; done: Promise<unknown> } | undefined
  settleStaleRuns(d.home, new Set())

  const pickModel = (b: { provider?: string; model?: string }) => {
    const provider = (b.provider || d.defaultProvider() || 'mock') as ProviderId
    const model = b.model || defaultModelFor(provider, d.resolveConnection)
    const mo = { ...d.modelOptions, provider, model, env: d.modelEnv(), resolveConnection: d.resolveConnection, mockScript: provider === 'mock' ? (d.modelOptions?.mockScript ?? (d.env.ODE_MOCK_SCRIPT as any)) : undefined }
    const baseURL = mo.baseURL ?? (isConnectionProvider(provider) ? d.resolveConnection(connectionIdOf(provider))?.baseURL : undefined)
    const price = (u: { inputTokens: number; outputTokens: number }) => (provider === 'mock' ? 0 : usageCostUSD(provider, model, u, provider.startsWith('conn:') ? listConnections(d.home) : []))
    return { provider, model, id: `${provider}/${model}`, build: () => d.makeModel(mo), ...(baseURL ? { baseURL } : {}), price }
  }
  const budget = (asked: number | undefined, def: number, ceiling: number | undefined) => {
    if (asked === undefined) return def
    if (typeof asked !== 'number' || !Number.isFinite(asked) || asked <= 0) throw new SelfImproveError('The budget must be a positive number of USD.')
    const cap = Math.min(ceiling ?? MAX_BUDGET_USD, MAX_BUDGET_USD)
    if (asked > cap) throw new SelfImproveError(`The budget can be at most $${cap}${ceiling !== undefined ? ' (set by your administrator)' : ''}.`, ceiling !== undefined ? 'locked' : 'bad-input')
    return asked
  }
  const evaluatorFor = (project: string, m: { provider: string; model: string }, signal: AbortSignal) => d.evaluator ?? worktreeEvaluator(d.inProcess, { project, provider: m.provider, model: m.model, signal })

  app.get('/api/self-improve', (c) => {
    const o = opt()
    const res: SelfImproveResponse = { optimize: { ...o, ...(optRuns.size ? { running: [...optRuns.keys()][0] } : {}) }, evolve: { ...evo(), running: !!evoRun }, evalsets: listEvalSets(d.home), encrypted: !!dataCipher() }
    return c.json(res)
  })
  app.put('/api/self-improve', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as SelfImprovePutBody
    try {
      const file = path.join(d.home, '.ode', 'settings.json')
      const s: Record<string, any> = fs.existsSync(file) ? JSON.parse(readSettingsText(file)) : {}
      for (const sec of ['optimize', 'evolve'] as const) {
        const x = b[sec] as Record<string, unknown> | undefined
        if (!x) continue
        const f = sec === 'optimize' ? opt() : evo()
        const patch: Record<string, unknown> = {}
        if (x.enabled !== undefined) {
          if (typeof x.enabled !== 'boolean') throw new SelfImproveError('enabled must be true or false')
          if (x.enabled && !f.allowed) throw new SelfImproveError('Set by your administrator.', 'locked')
          patch.enabled = x.enabled
        }
        if (x.maxUsd !== undefined) patch.maxUsd = budget(x.maxUsd as number, f.maxUsd, f.maxUsdCeiling)
        const n = sec === 'optimize' ? 'maxMetricCalls' : 'maxRounds'
        if (x[n] !== undefined) {
          if (!Number.isInteger(x[n]) || (x[n] as number) < 1 || (x[n] as number) > (sec === 'optimize' ? 1000 : 50)) throw new SelfImproveError(`${n} must be a whole number from 1 to ${sec === 'optimize' ? 1000 : 50}`)
          patch[n] = x[n]
        }
        s[sec] = { ...(s[sec] && typeof s[sec] === 'object' ? s[sec] : {}), ...patch }
      }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      writeSettingsJson(file, s)
      return c.json({ optimize: opt(), evolve: { ...evo(), running: !!evoRun }, evalsets: listEvalSets(d.home), encrypted: !!dataCipher() } satisfies SelfImproveResponse)
    } catch (e) {
      return fail(c, e)
    }
  })

  // ---- evaluation sets ----
  app.get('/api/evalsets', (c) => c.json({ evalsets: listEvalSets(d.home) }))
  app.get('/api/evalsets/:name', (c) => {
    try {
      const s = loadEvalSet(d.home, c.req.param('name'))
      return c.json({ name: s.name, tasks: s.tasks, updatedAt: s.updatedAt })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.put('/api/evalsets/:name', async (c) => {
    try {
      const b = (await c.req.json().catch(() => ({}))) as { tasks?: unknown }
      const s = saveEvalSet(d.home, c.req.param('name'), b.tasks ?? b)
      return c.json({ name: s.name, tasks: s.tasks, updatedAt: s.updatedAt })
    } catch (e) {
      return fail(c, e)
    }
  })
  app.delete('/api/evalsets/:name', (c) => c.json({ ok: deleteEvalSet(d.home, c.req.param('name')) }))

  // ---- optimize ----
  const planOptimize = (b: OptimizeBody) => {
    const f = opt()
    assertFeatureOn('optimize', f)
    if (!b || typeof b.cwd !== 'string' || !path.isAbsolute(b.cwd)) throw new SelfImproveError('cwd must be an absolute project folder')
    const target = resolveTarget(parseTarget(String(b.target ?? '')), { home: d.home, cwd: b.cwd })
    const set = loadEvalSet(d.home, String(b.evalset ?? ''))
    const maxMetricCalls = b.maxMetricCalls ?? f.maxMetricCalls
    if (!Number.isInteger(maxMetricCalls) || maxMetricCalls < set.tasks.length || maxMetricCalls > 1000) throw new SelfImproveError(`maxMetricCalls must be between the number of tasks (${set.tasks.length}) and 1000.`)
    const maxUsd = budget(b.maxUsd, f.maxUsd, f.maxUsdCeiling)
    const m = pickModel(b)
    const estimate = estimateOptimize({ tasks: set.tasks.length, maxMetricCalls, price: m.price, maxUsd })
    return { f, target, set, maxMetricCalls, maxUsd, m, estimate }
  }
  app.post('/api/optimize/estimate', async (c) => {
    try {
      const p = planOptimize((await c.req.json().catch(() => ({}))) as OptimizeBody)
      return c.json({ estimate: p.estimate, tasks: p.set.tasks.length, model: p.m.id, target: { kind: p.target.kind, name: p.target.name, file: p.target.writeTo }, priceUnknown: p.estimate.usd === undefined } satisfies EstimateResponse)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/optimize/runs', async (c) => {
    try {
      const b = (await c.req.json().catch(() => ({}))) as OptimizeBody
      const p = planOptimize(b)
      if (b.confirm !== true) throw new SelfImproveError('Look at the estimate first and confirm the run.', 'confirm')
      if (p.estimate.overBudget) throw new SelfImproveError(`The estimate ($${p.estimate.usd}) is above the budget ($${p.maxUsd}). Raise the budget or lower the number of calls.`, 'over-budget')
      if (optRuns.size) throw new SelfImproveError('Another optimize run is going; wait for it or stop it.', 'busy')
      const id = shortId('opt')
      let run = newRun({ id, target: p.target, evalset: p.set.name, taskIds: p.set.tasks.map((t) => t.id), cwd: b.cwd, model: p.m.id, estimate: p.estimate })
      saveRun(d.home, run)
      const ctl = new AbortController()
      optRuns.set(id, ctl)
      const meter = new BudgetMeter(p.maxUsd, p.maxMetricCalls)
      const evaluate = evaluatorFor(b.cwd, p.m, ctl.signal)
      const model = p.m.build().model
      const redactor = d.enterprise()?.redactor
      void (async () => {
        try {
          const r = await runGepa({
            seed: p.target.text,
            tasks: p.set.tasks,
            meter,
            evaluate: (text, task) => evaluate([{ rel: p.target.overlay, text }], task),
            reflect: async (x) => reflectOnce({ model, target: p.target, text: x.text, examples: x.examples, ...(p.m.baseURL ? { baseURL: p.m.baseURL } : {}), ...(redactor ? { redactor } : {}), price: p.m.price, signal: ctl.signal }),
            check: (text) => checkTargetText(p.target, text, p.target.text) ?? (criticReasons(text, p.set.tasks, p.target.text)[0] || undefined),
            shouldStop: () => ctl.signal.aborted,
            onProgress: (g) => {
              run = { ...run, progress: `${g.phase} · ${g.calls}/${g.maxCalls} · best ${g.best.toFixed(2)}`, spent: { calls: meter.calls, usd: meter.view().usd, unpriced: meter.unpriced } }
              saveRun(d.home, run)
            },
          })
          run = finishRun(run, r, { calls: meter.calls, usd: meter.view().usd, unpriced: meter.unpriced })
        } catch (e) {
          run = { ...run, status: ctl.signal.aborted ? 'stopped' : 'failed', error: String((e as Error)?.message ?? e).slice(0, 300), finishedAt: new Date().toISOString(), progress: undefined, spent: { calls: meter.calls, usd: meter.view().usd, unpriced: meter.unpriced } }
        } finally {
          optRuns.delete(id)
          saveRun(d.home, run)
        }
      })()
      return c.json(summary(run), 202)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.get('/api/optimize/runs', (c) => c.json({ runs: listRuns(d.home).map(summary) }))
  app.get('/api/optimize/runs/:id', (c) => {
    try {
      return c.json(loadRun(d.home, c.req.param('id')))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/optimize/runs/:id/:op{stop|approve|reject|rollback}', async (c) => {
    const id = c.req.param('id')
    const op = c.req.param('op')
    try {
      if (op === 'stop') {
        optRuns.get(id)?.abort()
        return c.json(summary(loadRun(d.home, id)))
      }
      const b = (await c.req.json().catch(() => ({}))) as { force?: boolean }
      const r = op === 'approve' ? approveRun(d.home, id, { force: b.force === true }) : op === 'reject' ? rejectRun(d.home, id) : rollbackRun(d.home, id)
      return c.json(summary(r))
    } catch (e) {
      return fail(c, e)
    }
  })

  // ---- evolve ----
  const planEvolve = (b: EvolveBody) => {
    const f = evo()
    assertFeatureOn('evolve', f)
    if (!b || typeof b.cwd !== 'string' || !path.isAbsolute(b.cwd)) throw new SelfImproveError('cwd must be an absolute project folder')
    const set = loadEvalSet(d.home, String(b.evalset ?? ''))
    const int = (v: unknown, def: number, lo: number, hi: number, name: string) => {
      if (v === undefined) return def
      if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) throw new SelfImproveError(`${name} must be a whole number from ${lo} to ${hi}`)
      return v as number
    }
    const rounds = int(b.rounds, f.maxRounds, 1, 50, 'rounds')
    const candidatesPerRound = int(b.candidatesPerRound, EVOLVE_DEFAULTS.candidatesPerRound, 1, 4, 'candidatesPerRound')
    const repeats = int(b.repeats, EVOLVE_DEFAULTS.repeats, 1, 5, 'repeats')
    const maxUsd = budget(b.maxUsd, f.maxUsd, f.maxUsdCeiling)
    const m = pickModel(b)
    const estimate = estimateEvolve({ tasks: set.tasks.length, rounds, candidatesPerRound, repeats, price: m.price, maxUsd })
    return { set, rounds, candidatesPerRound, repeats, maxUsd, m, estimate }
  }
  app.post('/api/evolve/estimate', async (c) => {
    try {
      const p = planEvolve((await c.req.json().catch(() => ({}))) as EvolveBody)
      return c.json({ estimate: p.estimate, tasks: p.set.tasks.length, model: p.m.id, priceUnknown: p.estimate.usd === undefined } satisfies EstimateResponse)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/evolve/runs', async (c) => {
    try {
      const b = (await c.req.json().catch(() => ({}))) as EvolveBody
      const p = planEvolve(b)
      if (b.confirm !== true) throw new SelfImproveError('Look at the estimate first and confirm the run.', 'confirm')
      if (p.estimate.overBudget) throw new SelfImproveError(`The estimate ($${p.estimate.usd}) is above the budget ($${p.maxUsd}). Raise the budget or run fewer rounds.`, 'over-budget')
      if (evoRun || readEvolveStatus(d.home)?.state === 'running') {
        if (evoRun) throw new SelfImproveError('An evolution run is going; wait for it or stop it.', 'busy')
      }
      const ctl = new AbortController()
      const meter = new BudgetMeter(p.maxUsd, p.estimate.evalRuns)
      const evaluate = evaluatorFor(b.cwd, p.m, ctl.signal)
      const model = p.m.build().model
      const redactor = d.enterprise()?.redactor
      const overlayOf = (dir: string): Overlay => {
        const out: Overlay = []
        const skills = path.join(dir, 'skills')
        if (fs.existsSync(skills)) for (const s of fs.readdirSync(skills)) {
          const f = path.join(skills, s, 'SKILL.md')
          if (fs.existsSync(f)) out.push({ rel: path.join('.ode', 'skills', s, 'SKILL.md'), text: fs.readFileSync(f, 'utf8') })
        }
        const agents = path.join(dir, 'agents')
        if (fs.existsSync(agents)) for (const a of fs.readdirSync(agents)) if (a.endsWith('.md')) out.push({ rel: path.join('.ode', 'agents', a), text: fs.readFileSync(path.join(agents, a), 'utf8') })
        return out
      }
      const runId = shortId('evo')
      const done = runEvolve({
        home: d.home,
        tasks: p.set.tasks,
        rounds: p.rounds,
        candidatesPerRound: p.candidatesPerRound,
        repeats: p.repeats,
        meter,
        runId,
        signal: ctl.signal,
        evaluate: (dir, task) => evaluate(overlayOf(dir), task),
        propose: (x) => proposeEdits({ model, ...x, ...(p.m.baseURL ? { baseURL: p.m.baseURL } : {}), ...(redactor ? { redactor } : {}), price: p.m.price, signal: ctl.signal }),
      }).finally(() => {
        evoRun = undefined
      })
      evoRun = { ctl, done }
      return c.json({ run: runId, estimate: p.estimate }, 202)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.get('/api/evolve', async (c) => {
    const repo = evolveDir(d.home)
    const exists = fs.existsSync(path.join(repo, '.git'))
    const st = readEvolveStatus(d.home)
    const res: EvolveResponse = {
      ...(st ? { status: st.state === 'running' && !evoRun ? { ...st, state: 'stopped' as const } : st } : {}),
      history: readHistory(d.home).reverse(),
      generations: exists ? await generations(d.home) : [],
      ...(installedHarness(d.home) ? { installed: installedHarness(d.home)! } : {}),
      adoptions: readAdoptions(d.home),
      repo,
      exists,
    }
    return c.json(res)
  })
  app.get('/api/evolve/diff/:commit', async (c) => {
    const commit = c.req.param('commit')
    if (!/^[0-9a-f]{7,40}$/.test(commit)) return c.json({ error: 'give a commit id' }, 400)
    try {
      const diff = await git(evolveDir(d.home), ['show', '--format=%H%n%s%n', '--stat', '--patch', commit, '--', 'skills', 'agents'])
      return c.json({ commit, diff: diff.slice(0, 200_000) })
    } catch {
      return c.json({ error: `no generation ${commit}` }, 404)
    }
  })
  app.post('/api/evolve/stop', (c) => {
    requestStop(d.home)
    evoRun?.ctl.abort()
    return c.json({ ok: true })
  })
  app.post('/api/evolve/adopt', async (c) => {
    try {
      if (evoRun) throw new SelfImproveError('Wait for the evolution run to finish before adopting.', 'busy')
      const b = (await c.req.json().catch(() => ({}))) as { commit?: string }
      return c.json(await adoptHarness(d.home, b.commit ? { commit: b.commit } : {}))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/evolve/revert', async (c) => {
    try {
      return c.json(await revertHarness(d.home))
    } catch (e) {
      return fail(c, e)
    }
  })
  app.post('/api/evolve/reset', async (c) => {
    try {
      if (evoRun) throw new SelfImproveError('Wait for the evolution run to finish first.', 'busy')
      const b = (await c.req.json().catch(() => ({}))) as { commit?: string }
      return c.json({ head: await resetTo(d.home, String(b.commit ?? '')) })
    } catch (e) {
      return fail(c, e)
    }
  })

  return {
    async close() {
      for (const ctl of optRuns.values()) ctl.abort()
      evoRun?.ctl.abort()
      await evoRun?.done.catch(() => {})
    },
  }
}
