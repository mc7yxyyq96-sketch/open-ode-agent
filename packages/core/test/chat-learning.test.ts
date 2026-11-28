import { describe, expect, it } from 'vitest'
import { chatLearning, chatSwitchPatch } from '../src'

// BL-190: a chat's own memory / lessons switches, the settings and run-only overrides

describe('chatLearning (BL-190)', () => {
  it('defaults to on, and follows the settings when the chat has no switch', () => {
    expect(chatLearning(undefined, {})).toEqual({ memory: true, experience: true, experienceSwitch: true, memorySource: 'setting', experienceSource: 'setting', experienceBlockedByMemory: false })
    expect(chatLearning({}, { experience: { enabled: false } })).toMatchObject({ memory: true, experience: false, experienceSource: 'setting' })
    expect(chatLearning({}, { memory: { enabled: false } })).toMatchObject({ memory: false, experience: false, experienceSwitch: true, experienceBlockedByMemory: true })
  })
  it('the chat beats the setting; a run override beats the chat', () => {
    const s = { memory: { enabled: false }, experience: { enabled: false } }
    expect(chatLearning({ memory: true, experience: true }, s)).toMatchObject({ memory: true, experience: true, memorySource: 'chat', experienceSource: 'chat' })
    expect(chatLearning({ memory: true, experience: true }, s, { experience: false })).toMatchObject({ memory: true, experience: false, experienceSource: 'run', memorySource: 'chat' })
    expect(chatLearning({ memory: true }, {}, { memory: false })).toMatchObject({ memory: false, memorySource: 'run', experience: false })
  })
  it('lessons never work without memory', () => {
    expect(chatLearning({ memory: false, experience: true }, {})).toMatchObject({ memory: false, experience: false, experienceSwitch: true, experienceBlockedByMemory: true })
    expect(chatLearning({ memory: false, experience: false }, {}).experienceBlockedByMemory).toBe(false)
  })
  it('chatSwitchPatch: on / off for this chat, null back to the setting, nothing for bad input', () => {
    expect(chatSwitchPatch('memory', false)).toEqual({ memory: false })
    expect(chatSwitchPatch('experience', true)).toEqual({ experience: true })
    const reset = chatSwitchPatch('experience', null)!
    expect('experience' in reset && reset.experience === undefined).toBe(true)
    expect(chatSwitchPatch('memory', 'yes')).toBeUndefined()
  })
})
