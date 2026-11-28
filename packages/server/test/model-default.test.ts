import { describe, expect, it } from 'vitest'
import { defaultProviderOf } from '../src/model-default'

const providers = [
  { id: 'mock' as const, available: true },
  { id: 'deepseek' as const, available: true },
  { id: 'conn:local' as const, available: true, connection: { id: 'local', preset: 'custom', protocol: 'openai' as const } },
]
describe('provider defaults', () => {
  it('prefers a saved connection (e.g. an intranet model)', () => expect(defaultProviderOf(providers, false)).toBe('conn:local'))
  it('keeps scripted runs on mock even when connections and paid keys exist', () => expect(defaultProviderOf(providers, true)).toBe('mock'))
  it('honours an available explicit CLI choice', () => expect(defaultProviderOf(providers, false, 'deepseek')).toBe('deepseek'))
  it('falls back to built-ins when the connection is unavailable', () => expect(defaultProviderOf(providers.map((p) => (p.connection ? { ...p, available: false } : p)), false)).toBe('deepseek'))
})
