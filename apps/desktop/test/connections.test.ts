import { describe, expect, it } from 'vitest'
import type { ConnectionSummary } from '@ode/server'
import { addModelId, connMonogram, connStatus, filterPresets, keyLine, keyProblem, modelCount, presetGroups, refreshNote, setAll, testNote, toggleModel } from '../src/renderer/src/lib/connections'

// BL-050a: pure helpers behind the Connections page.

const conn = (over: Partial<ConnectionSummary> = {}): ConnectionSummary =>
  ({ id: 'c_0123456789', name: 'DeepSeek', preset: 'deepseek', protocol: 'openai-chat', baseURL: 'https://api.deepseek.com/v1', enabled: true, models: [{ id: 'deepseek-chat', enabled: true }], key: 'stored', keyHint: '••••abcd', keyEnv: 'DEEPSEEK_API_KEY', builtin: true, usable: true, createdAt: '', updatedAt: '', ...over }) as ConnectionSummary

describe('connStatus / keyLine', () => {
  it('walks off → needs key → no models → ready / saved', () => {
    expect(connStatus(conn({ enabled: false })).label).toBe('Off')
    expect(connStatus(conn({ key: 'missing', usable: false }))).toMatchObject({ tone: 'warn', label: 'Needs key' })
    expect(connStatus(conn({ models: [{ id: 'x', enabled: false }] })).label).toBe('No models')
    expect(connStatus(conn())).toMatchObject({ tone: 'ok', label: 'Ready', detail: '1 model in the picker' })
    expect(connStatus(conn({ builtin: false, usable: false })).label).toBe('Saved')
  })
  it('describes the key source without the key', () => {
    expect(keyLine(conn())).toBe('Stored in the OS keychain ••••abcd')
    expect(keyLine(conn(), true)).toBe('Stored on this machine (no keyring) ••••abcd')
    // never the variable's name
    expect(keyLine(conn({ key: 'env' }))).toBe('From an environment variable')
    expect(keyLine(conn({ key: 'missing' }))).not.toContain('DEEPSEEK_API_KEY')
    expect(keyLine(conn({ key: 'none' }))).toMatch(/local/)
    expect(keyLine(conn({ key: 'missing' }))).toBe('No key yet.')
  })
})

describe('presets', () => {
  it('groups hosted, local and custom and searches by protocol', () => {
    const g = presetGroups(filterPresets(''))
    expect(g.map((x) => x.id)).toEqual(['hosted', 'local', 'custom'])
    expect(g[1]!.presets.map((p) => p.id)).toEqual(expect.arrayContaining(['ollama', 'lmstudio']))
    expect(filterPresets('offline').every((p) => p.local)).toBe(true)
    expect(filterPresets('gemini').map((p) => p.id)).toContain('gemini')
    expect(presetGroups(filterPresets('zzz'))).toEqual([])
  })
  it('monograms', () => {
    expect(connMonogram('DeepSeek')).toBe('De')
    expect(connMonogram('LM Studio')).toBe('LS')
    expect(connMonogram('Qwen (DashScope)')).toBe('Qw')
  })
})

describe('models', () => {
  const ms = [
    { id: 'a', enabled: true },
    { id: 'b', enabled: false },
  ]
  it('toggles, bulk-sets and counts', () => {
    expect(toggleModel(ms, 'b')[1]!.enabled).toBe(true)
    expect(setAll(ms, ['a'], false).map((m) => m.enabled)).toEqual([false, false])
    expect(modelCount(conn({ models: ms }))).toBe('1/2')
  })
  it('validates hand-added ids', () => {
    expect(addModelId(ms, ' ')).toEqual({ error: 'Type a model id' })
    expect(addModelId(ms, 'a')).toEqual({ error: 'a is already listed' })
    expect(addModelId(ms, 'bad id')).toHaveProperty('error')
    expect(addModelId(ms, 'gemini-2.5-flash-thinking-*')).toEqual({ error: 'Letters, digits and . : / @ + - _ only' })
    expect(addModelId(ms, 'qwen3-coder:30b')).toEqual({ models: [...ms, { id: 'qwen3-coder:30b', enabled: true }] })
  })
})

describe('notes', () => {
  it('test and refresh results read well', () => {
    expect(testNote({ ok: true, latencyMs: 42, models: ['a', 'b'] } as any).text).toBe('Connected in 42 ms · 2 models listed')
    expect(testNote({ ok: false, error: 'the key was rejected (401)', models: [] } as any)).toEqual({ ok: false, text: 'the key was rejected (401)' })
    // BL-273c: kinds are told in plain words and the worth-a-health-check ones offer it
    expect(testNote({ ok: false, kind: 'html', error: 'raw', models: [] } as any)).toMatchObject({ ok: false, text: expect.stringMatching(/web page, not an API/) })
    expect(testNote({ ok: false, kind: 'auth', models: [] } as any)).toEqual({ ok: false, text: 'The key was rejected. Check that it is a key for this service and has not expired.' })
    expect(testNote({ ok: true, kind: 'empty', latencyMs: 9, models: [] } as any)).toMatchObject({ ok: true, warn: true, text: expect.stringMatching(/lists no models/) })
    expect(refreshNote({ ok: true, models: [], added: [] } as any)).toMatch(/no models/)
    expect(refreshNote({ ok: true, models: ['a'], added: [] } as any)).toMatch(/up to date/)
    expect(refreshNote({ ok: true, models: ['a', 'b'], added: ['b'] } as any)).toBe('1 new model found: b. New ones start turned off.')
  })
  it('flags pasted keys that look wrong', () => {
    expect(keyProblem('')).toBeTruthy()
    expect(keyProblem('sk-abc def123')).toMatch(/spaces/)
    expect(keyProblem('short')).toMatch(/short/)
    expect(keyProblem('  sk-1234567890  ')).toBeUndefined()
  })
})
