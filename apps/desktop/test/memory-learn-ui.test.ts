// BL-115a: memory page logic for suggestions, pins, filters and export (pure functions)
import type { MemoryCandidateEntry, MemoryEntry, MemoryResponse } from '@ode/server'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { applyMemoryFilter, candidateMeta, groupMemories, memoryExportName, memoryFilterCounts, memoryFilterLabel, sourceLabel, suggestionState } from '../src/renderer/src/lib/memory'

afterEach(() => _resetLocale({ pref: 'en' }))
const m = (id: string, text: string, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: `2026-10-${id.padStart(2, '0')}T00:00:00Z`, active: true, ...extra })
const items = [m('1', 'Reply in Chinese', { pinned: true }), m('2', 'Use pnpm here', { scope: 'project', project: '/w/shop', source: 'learned' }), m('3', 'Small commits'), m('4', 'Tabs', { scope: 'project', project: '/w/shop', pinned: true })]
const cand = (over: Partial<MemoryCandidateEntry> = {}): MemoryCandidateEntry => ({ id: 'cand_1', text: 'Prefer tabs', scope: 'user', kind: 'preference', confidence: 0.8, seen: 1, quote: 'Prefer tabs', createdAt: '2026-10-30T00:00:00Z', ...over })
const res = (over: Partial<MemoryResponse> = {}): MemoryResponse => ({ enabled: true, autoLearn: true, memories: items, candidates: [cand()], file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 }, ...over })

describe('memory suggestions & pins (BL-115a)', () => {
  it('filters and counts by pinned / scope', () => {
    expect(applyMemoryFilter(items, 'pinned').map((x) => x.id)).toEqual(['1', '4'])
    expect(applyMemoryFilter(items, 'project').map((x) => x.id)).toEqual(['2', '4'])
    expect(applyMemoryFilter(items, 'user').map((x) => x.id)).toEqual(['1', '3'])
    expect(memoryFilterCounts(items)).toEqual({ all: 4, pinned: 2, project: 2, user: 2, assistant: 0, coding: 0 })
    expect(memoryFilterLabel('user')).toBe('Everywhere')
  })

  it('pinned memories lead their group', () => {
    const user = groupMemories(items, '/w/shop').find((g) => g.key === 'user')!
    expect(user.items.map((x) => x.id)).toEqual(['1', '3'])
    const project = groupMemories(items, '/w/shop').find((g) => g.key === 'project')!
    expect(project.items.map((x) => x.id)).toEqual(['4', '2'])
  })

  it('labels learned memories and suggestions (en + zh)', () => {
    expect(sourceLabel({ source: 'learned' })).toBe('Learned from a chat')
    expect(candidateMeta(cand())).toBe('Preference · likely')
    expect(candidateMeta(cand({ kind: 'fact', confidence: 0.5, seen: 3, scope: 'project' }))).toBe('Fact · a guess · said in 3 chats · this project')
    _resetLocale({ pref: 'zh-CN' })
    expect(sourceLabel({ source: 'learned' })).toBe('从聊天中学到')
    expect(candidateMeta(cand({ seen: 2 }))).toBe('偏好 · 较可能 · 在 2 个聊天中提到')
  })

  it('export file name and the end-of-turn note state', () => {
    expect(memoryExportName(new Date(2026, 9, 30, 20, 0))).toBe('agent-memory-2026-10-30.json')
    expect(suggestionState('cand_1', 'Prefer tabs', res())).toBe('pending')
    expect(suggestionState('cand_1', 'Prefer tabs', res({ candidates: [], memories: [m('9', 'Prefer tabs', { source: 'learned' })] }))).toBe('saved')
    expect(suggestionState('cand_1', 'Prefer tabs', res({ candidates: [] }))).toBe('gone')
    expect(suggestionState('cand_1', 'Prefer tabs', undefined)).toBe('pending')
  })
})
