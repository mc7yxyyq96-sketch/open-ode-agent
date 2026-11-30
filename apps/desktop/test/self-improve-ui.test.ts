import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { localizeCommands } from '../src/renderer/src/lib/command-names'
import { builtinCommands, parseSlash } from '../src/renderer/src/lib/picker'
import { estimateLines, evolveStateText, parseTasksText, runActions, runResult, runStatusLabel, SELF_IMPROVE_ERRORS, selfImproveError, verdictLabel } from '../src/renderer/src/lib/selfimprove'

afterEach(() => _resetLocale())
const cmds = () => builtinCommands({ modes: [], models: [], canCompact: true, canNew: true })
const est = (x: Record<string, unknown> = {}) => ({ estimate: { evalRuns: 40, modelCalls: 12, inputTokens: 1_000_000, outputTokens: 90_000, usd: 0.42, maxUsd: 2, overBudget: false, ...x }, tasks: 4, model: 'deepseek/deepseek-chat', priceUnknown: false })

describe('/optimize and /evolve (/优化, /进化)', () => {
  it('open the page, with an optional skill:/role: target', () => {
    expect(parseSlash('/optimize', cmds())).toEqual({ kind: 'optimize' })
    expect(parseSlash('/optimize skill:code-review please', cmds())).toEqual({ kind: 'optimize', target: 'skill:code-review' })
    expect(parseSlash('/optimize something else', cmds())).toEqual({ kind: 'optimize' })
    expect(parseSlash('/evolve', cmds())).toEqual({ kind: 'evolve' })
    expect(parseSlash('/optimize', builtinCommands({ modes: [], models: [], canCompact: true, canNew: true, canOptimize: false }))).toBeNull()
  })
  it('have Chinese names that do not clash and still answer to the English ones', () => {
    const zh = localizeCommands(cmds(), 'zh-CN')
    const names = zh.flatMap((c) => [c.name, ...(c.alias ? [c.alias] : [])])
    expect(new Set(names).size).toBe(names.length)
    expect(zh.find((c) => c.name === 'optimize')).toMatchObject({ alias: '优化', keys: ['youhua', 'yh'] })
    expect(zh.find((c) => c.name === 'evolve')).toMatchObject({ alias: '进化', keys: ['jinhua', 'jh'] })
    expect(parseSlash('/优化 role:reviewer', zh)).toEqual({ kind: 'optimize', target: 'role:reviewer' })
    expect(parseSlash('/进化', zh)).toEqual({ kind: 'evolve' })
    expect(parseSlash('/evolve', zh)).toEqual({ kind: 'evolve' })
  })
})

describe('self-improvement page text', () => {
  it('shows the estimate before a run, in English and Chinese', () => {
    _resetLocale({ pref: 'en' })
    expect(estimateLines(est())).toEqual(['Model deepseek/deepseek-chat · 4 tasks', 'Up to 40 evaluation chats and about 12 other model calls', 'About 1,000,000 input and 90,000 output tokens', 'Estimated cost $0.4200 · budget $2.00'])
    expect(estimateLines(est({ overBudget: true, usd: 3 })).at(-1)).toBe('Above the budget: raise the budget or make the run smaller.')
    expect(estimateLines({ ...est({ usd: undefined }), priceUnknown: true })[3]).toContain('only the call caps limit the run')
    _resetLocale({ pref: 'zh-CN' })
    expect(estimateLines(est())[1]).toBe('最多 40 次评测对话，另有约 12 次模型调用')
    expect(estimateLines(est())[3]).toBe('预估费用 $0.4200 · 预算 $2.00')
  })
  it('says what a run found and what you may do with it', () => {
    _resetLocale({ pref: 'en' })
    const done = { status: 'done' as const, seedMean: 0.5, bestMean: 0.75, gain: 0.25, noiseFloor: 0.125, recommended: true }
    expect(runResult(done)).toBe('50% → 75% (+25%, above the noise floor 13%)')
    expect(runActions(done)).toEqual(['approve', 'reject'])
    expect(runActions({ ...done, recommended: false })).toEqual(['force', 'reject'])
    expect(runResult({ ...done, recommended: false })).toContain('not recommended')
    expect(runActions({ status: 'done', bestMean: undefined })).toEqual(['reject'])
    expect(runResult({ status: 'done', seedMean: 0.5 })).toBe('Nothing better than the current text (50%).')
    expect(runActions({ status: 'applied', bestMean: 1 })).toEqual(['rollback'])
    expect(runActions({ status: 'running' })).toEqual(['stop'])
    expect(runActions({ status: 'rolled-back', bestMean: 1 })).toEqual([])
    _resetLocale({ pref: 'zh-CN' })
    expect(runStatusLabel('done')).toBe('已完成，等你处理')
    expect(verdictLabel('reject-noise')).toBe('已拒绝：在噪声范围内')
    expect(evolveStateText({ run: 'r', state: 'done', round: 2, rounds: 2, startedAt: '', spent: { calls: 8, usd: 0.1, unpriced: false }, accepted: ['a'], stop: 'rounds' })).toBe('已结束（所有轮次已完成）· 接受 1 个 · 8 次对话 · $0.1000')
  })
  it('reads typed tasks as lines or JSON', () => {
    expect(parseTasksText('# mine\nAdd a flag :: pnpm test\n\nExplain the cache')).toEqual([{ prompt: 'Add a flag', check: 'pnpm test' }, { prompt: 'Explain the cache' }])
    expect(parseTasksText('[{"prompt":"x"}]')).toEqual([{ prompt: 'x' }])
    expect(parseTasksText('{"tasks":[{"prompt":"y"}]}')).toEqual([{ prompt: 'y' }])
    expect(parseTasksText('[oops')).toHaveProperty('error')
    expect(parseTasksText('  ')).toHaveProperty('error')
  })
  it('translates the API messages', () => {
    for (const m of SELF_IMPROVE_ERRORS) expect(ZH_CN[m], m).toBeTruthy()
    _resetLocale({ pref: 'zh-CN' })
    const id = (s: string) => `?${s}`
    expect(selfImproveError('Look at the estimate first and confirm the run.', id)).toBe('请先查看预估并确认运行。')
    expect(selfImproveError('The estimate ($3.1) is above the budget ($2). Raise the budget or run fewer rounds.', id)).toBe('预估费用（$3.1）超出预算（$2）。请提高预算或缩小运行规模。')
    expect(selfImproveError('No evaluation set called toy. Create one with: ode evalset import <file.json> --name toy', id)).toBe('没有名为 toy 的评测集。')
    expect(selfImproveError('something new', id)).toBe('?something new')
    _resetLocale({ pref: 'en' })
    expect(selfImproveError('Look at the estimate first and confirm the run.', id)).toBe('Look at the estimate first and confirm the run.')
  })
})
