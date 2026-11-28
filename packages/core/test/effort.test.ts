
import { describe, expect, it } from 'vitest'
import { effortLevel, levelsFromEfforts, thinkingBodyFields, } from '../src'
import { effectiveThinking, sdkReasoningFor, } from '../src/provider/vendors'

/** feat/model-picker: five effort levels (关闭/低/中/高/极高) and the subscription's reasoning_effort. */


describe('effort levels', () => {
  it('maps OpenAI-style effort names onto levels, in order (xhigh and max distinct)', () => {
    expect(levelsFromEfforts(['max', 'xhigh', 'medium', 'low', 'none'])).toEqual(['off', 'low', 'medium', 'xhigh', 'max'])
    expect(levelsFromEfforts(['xhigh', 'medium', 'low', 'none'])).toEqual(['off', 'low', 'medium', 'xhigh'])
    expect(levelsFromEfforts(['minimal', 'high', 'bogus'])).toEqual(['low', 'high'])
    expect(levelsFromEfforts([])).toEqual([])
    expect(levelsFromEfforts(undefined)).toBeUndefined()
    expect(effortLevel('none')).toBe('off')
    expect(effortLevel('xhigh')).toBe('xhigh')
    expect(effortLevel('max')).toBe('max')
    expect(effortLevel('x')).toBeUndefined()
  })

  it('medium and xhigh snap to the nearest level a vendor takes, ties going up', () => {
    expect(effectiveThinking('deepseek', 'deepseek-v4-pro', 'medium')).toBe('high')
    expect(effectiveThinking('deepseek', 'deepseek-v4-pro', 'xhigh')).toBe('max')
    expect(effectiveThinking('gemini', 'gemini-3-pro', 'medium')).toBe('high')
    expect(effectiveThinking('openai', 'gpt-5', 'max')).toBe('high')
    expect(effectiveThinking('openai', 'gpt-6-astra', 'xhigh')).toBe('xhigh')
    expect(effectiveThinking('openai', 'gpt-6-astra', 'max')).toBe('max')
    expect(effectiveThinking('openai', 'gpt-6-astra', 'off')).toBeUndefined()
    expect(effectiveThinking('glm', 'glm-4.6', 'medium')).toBe('high')
    expect(thinkingBodyFields('qwen', 'medium')).toEqual({ enable_thinking: true, thinking_budget: 4096 })
    expect(thinkingBodyFields('qwen', 'xhigh')).toEqual({ enable_thinking: true, thinking_budget: 16384 })
    expect(thinkingBodyFields('ollama', 'medium')).toEqual({ reasoning_effort: 'medium' })
    expect(thinkingBodyFields('ollama', 'xhigh')).toEqual({ reasoning_effort: 'high' })
    expect(thinkingBodyFields('openrouter', 'medium')).toEqual({ reasoning: { effort: 'medium' } })
    expect(thinkingBodyFields('openrouter', 'xhigh')).toEqual({ reasoning: { effort: 'xhigh' } })
    expect(sdkReasoningFor('anthropic', 'medium')).toBe('medium')
    expect(sdkReasoningFor('anthropic', 'xhigh', 'claude-sonnet-5-5')).toBe('xhigh')
    expect(sdkReasoningFor('anthropic', 'max', 'claude-sonnet-5-5')).toBe('max')
    expect(sdkReasoningFor('anthropic', 'xhigh', 'claude-sonnet-4-6')).toBe('max')
    expect(sdkReasoningFor('openai', 'medium', 'gpt-5')).toBe('medium')
    expect(sdkReasoningFor('openai', 'xhigh', 'gpt-6-astra')).toBe('xhigh')
    expect(sdkReasoningFor('openai', 'max', 'gpt-6-astra')).toBe('max')
  })
})

