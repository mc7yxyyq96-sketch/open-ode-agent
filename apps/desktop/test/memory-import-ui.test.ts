// BL-166: the Memory page's import preview (pure helpers)
import type { MemoryImportResponse } from '@ode/server'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { importFormatLabel, importProfileText, importSkipReason, importSummary, MEMORY_IMPORT_ACCEPT, PROFILE_IMPORT_CHOICES } from '../src/renderer/src/lib/memory'

afterEach(() => _resetLocale({ pref: 'en' }))
const rep = (over: Partial<MemoryImportResponse> = {}): MemoryImportResponse => ({
  format: 'text',
  dryRun: true,
  found: 4,
  added: [{ id: 'mem_1', text: 'Prefer pnpm', scope: 'user', source: 'user', createdAt: '2026-10-31T00:00:00Z' } as any, { id: 'mem_2', text: 'Small commits', scope: 'user', source: 'user', createdAt: '2026-10-31T00:00:00Z' } as any],
  duplicates: [{ text: 'Tabs', at: 3 }],
  skipped: [{ text: 'sk-abcdefghij…', at: 4, code: 'secret', reason: 'secret' }],
  candidatesIgnored: 0,
  total: 5,
  max: 200,
  ...over,
})

describe('memory import preview (BL-166)', () => {
  it('summarises what would be added', () => {
    expect(importSummary(rep())).toEqual({ title: '2 new memories to add', action: 'Add 2 memories', parts: ['4 found', '1 already remembered', '1 left out'], canImport: true })
    const none = importSummary(rep({ added: [], found: 1, duplicates: [{ text: 'x', at: 1 }], skipped: [], candidatesIgnored: 2 }))
    expect(none.canImport).toBe(false)
    expect(none.title).toBe('Nothing new to add')
    expect(none.parts).toEqual(['1 found', '1 already remembered', '2 unaccepted suggestions skipped'])
    expect(importSummary(rep({ added: [rep().added[0]!] })).action).toBe('Add 1 memory')
  })

  it('labels formats and skip reasons (en + zh)', () => {
    expect(importFormatLabel('ode-agent')).toBe('A Ode Agent memory export')
    expect(importSkipReason('secret')).toBe('Looks like a secret — never stored')
    expect(MEMORY_IMPORT_ACCEPT).toContain('.md')
    _resetLocale({ pref: 'zh-CN' })
    expect(importSummary(rep()).title).toBe('将添加 2 条新记忆')
    expect(importSummary(rep()).action).toBe('添加 2 条记忆')
    expect(importFormatLabel('json-list')).toBe('JSON 列表')
    expect(importSkipReason('too-long')).toBe('太长（最多 500 个字符）')
  })
})

describe('memory import preview with a profile (BL-352e)', () => {
  const prof = (action: NonNullable<MemoryImportResponse['profile']>['action'], o: Partial<NonNullable<MemoryImportResponse['profile']>> = {}) => ({ action, lines: 2, chars: 40, max: 4000, ...o })
  it('says what happens to your profile, and a profile-only change can be imported', () => {
    expect(importProfileText(undefined)).toBeUndefined()
    expect(importProfileText(prof('merged'))).toEqual({ text: 'Adds 2 lines your profile doesn’t have yet; your own lines stay.', tone: 'add' })
    expect(importProfileText(prof('set', { lines: 1 }), false)?.text).toBe('Your profile now has the one from the file (1 line).')
    expect(importProfileText(prof('replaced'))?.tone).toBe('warn')
    expect(importProfileText(prof('refused', { code: 'secret' }))?.text).toContain('looks like it contains a secret')
    expect(importProfileText(prof('same'))?.tone).toBe('same')
    expect(importSummary(rep({ profile: prof('merged') })).action).toBe('Add 2 memories + profile')
    const only = importSummary(rep({ added: [], profile: prof('set') }))
    expect(only).toMatchObject({ title: 'Your profile will be updated', action: 'Update profile', canImport: true })
    expect(importSummary(rep({ added: [], profile: prof('same') })).canImport).toBe(false)
    expect(PROFILE_IMPORT_CHOICES.map(([v]) => v)).toEqual(['merge', 'replace', 'skip'])
    _resetLocale({ pref: 'zh-CN' })
    expect(importProfileText(prof('merged'))?.text).toBe('补上你的资料里没有的 2 行，原有的都保留。')
    expect(importSummary(rep({ added: [], profile: prof('set') })).action).toBe('更新资料')
  })
})
