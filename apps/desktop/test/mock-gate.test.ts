// The scripted Mock provider never shows in packaged builds
import { describe, expect, it } from 'vitest'
import { serverEnvFor } from '../src/main/mock-gate'

describe('serverEnvFor', () => {
  it('drops the mock script and hides Mock in a packaged build', () => {
    const e = serverEnvFor({ PATH: '/bin', ODE_MOCK_SCRIPT: '/tmp/m.json' }, true)
    expect(e.ODE_MOCK_SCRIPT).toBeUndefined()
    expect(e.ODE_AGENT_NO_MOCK).toBe('1')
    expect(e.PATH).toBe('/bin')
  })
  it('keeps it in dev runs and for the packaged smoke test that opts in', () => {
    expect(serverEnvFor({ ODE_MOCK_SCRIPT: 'm' }, false)).toEqual({ ODE_MOCK_SCRIPT: 'm' })
    expect(serverEnvFor({ ODE_MOCK_SCRIPT: 'm', ODE_ALLOW_MOCK: '1' }, true).ODE_MOCK_SCRIPT).toBe('m')
  })
})
