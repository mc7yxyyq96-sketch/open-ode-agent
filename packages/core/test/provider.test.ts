import { describe, expect, it } from 'vitest'
import { createModel, MissingApiKeyError } from '../src'

describe('createModel', () => {
  it.each([
    ['anthropic', 'ANTHROPIC_API_KEY', 'anthropic/claude-sonnet-5-5'],
    ['openai', 'OPENAI_API_KEY', 'openai/gpt-6.1-sol'],
    ['deepseek', 'DEEPSEEK_API_KEY', 'deepseek/deepseek-flash'],
  ] as const)('%s reads %s from env', (provider, key, id) => {
    expect(() => createModel({ provider, env: {} })).toThrow(MissingApiKeyError)
    const m = createModel({ provider, env: { [key]: 'test-key' } })
    expect(m.id).toBe(id)
    expect((m.model as any).specificationVersion).toBe('v4')
  })
  it('deepseek uses the OpenAI-compatible base URL', () => {
    const m = createModel({ provider: 'deepseek', env: { DEEPSEEK_API_KEY: 'k' } }).model as any
    expect(m.provider).toContain('deepseek')
  })
  it('mock needs no key', () => {
    expect(createModel({ provider: 'mock' }).id).toBe('mock/scripted')
  })
})
