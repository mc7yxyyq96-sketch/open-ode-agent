import { describe, expect, it } from 'vitest'
import { runWorkCheck, workRoles } from '../scripts/work-model-check'
import { replayWork } from '../scripts/work-model-http'

const mockSettings = {
  ODE_WORK_MODEL: 'fixture-main',
  ODE_WORK_BASE_URL: 'http://127.0.0.1:1/v1',
  ODE_WORK_API_KEY: 'fixture-sensitive-key',
}

describe('general tasks with role-specific compatibility endpoints', () => {
  it('skips unconfigured live providers without a request', async () => {
    expect(await runWorkCheck({})).toEqual({ status: 'skipped' })
  })

  it.each([
    { ODE_WORK_BASE_URL: 'http://example.org/v1' },
    { ODE_WORK_ANALYST_BASE_URL: 'https://example.org/v1' },
    { ODE_WORK_ANALYST_MODEL: 'a', ODE_WORK_ANALYST_BASE_URL: 'https://example.org/v1' },
    { ODE_WORK_VERIFIER_MODEL: 'b', ODE_WORK_VERIFIER_API_KEY: 'fixture-other-secret' },
    { ODE_WORK_BASE_URL: 'https://user:pass@example.org/v1' },
    { ODE_WORK_BASE_URL: 'https://example.org/v1?token=fixture' },
  ])('fails incomplete or unsafe routes before sending any credentials', async override => {
    const result = await runWorkCheck({ ...mockSettings, ...override })
    expect(result).toEqual({ status: 'failed', stage: 'configuration', calls: 0, httpStatus: 0 })
  })

  it('accounts for requests and synthetic usage from four different HTTP services and checks both files', async () => {
    const { kind, visits, result } = await replayWork()
    expect(kind).toBe('local-http-replay-no-inference')
    expect(result).toMatchObject({
      status: 'passed', calls: 10, endpoints: 4, modelNames: 4, currency: 'CNY', sum: 404.75, maximum: 225.25,
      verifiedFiles: ['docx', 'xlsx'],
    })
    if (result.status !== 'passed') throw new Error('Replay did not finish')
    for (const [i, role] of workRoles.entries()) {
      const n = visits[role]
      expect(result.usage[role]).toEqual({
        requests: n, usageEvents: n, inputTokens: n * 100 * (i + 1), outputTokens: n * 10 * (i + 1), missingUsage: 0,
      })
    }
  })

  it('retains the original single-provider setup without requiring a follow-up', async () => {
    const { result } = await replayWork({ single: true })
    expect(result).toMatchObject({ status: 'passed', endpoints: 1, modelNames: 1, calls: 8 })
    expect(result).not.toHaveProperty('maximum')
  })

  it('routes different model ids through one configured service', async () => {
    const { result } = await replayWork({ sharedURL: true })
    expect(result).toMatchObject({ status: 'passed', endpoints: 1, modelNames: 4 })
  })

  it('routes identical model names to distinct endpoints and reports missing usage', async () => {
    const { result } = await replayWork({ sameModel: true, noUsage: 'analyst' })
    expect(result).toMatchObject({ status: 'passed', endpoints: 4, modelNames: 1, usage: {
      analyst: { requests: 4, missingUsage: 4, inputTokens: 0, outputTokens: 0 },
      verifier: { requests: 1, missingUsage: 0, inputTokens: 400, outputTokens: 40 },
    } })
  })

  it('does not fall back to the main model on a rejected handoff or expose the response', async () => {
    const replay = await replayWork({ reject: 'challenger' })
    expect(replay.visits).toEqual({ main: 2, analyst: 4, challenger: 1, verifier: 0 })
    expect(replay.result).toEqual({ status: 'failed', stage: 'challenger routing', calls: 7, httpStatus: 401 })
    expect(JSON.stringify(replay)).not.toContain('fixture-')
  })
})
