import type { MemoryEntry, MemoryResponse } from '@ode/server'
import { describe, expect, it } from 'vitest'
import { activeCount, filterMemories, folderName, groupMemories, instructionsState, memoryChip, sessionSwitchNote, sourceLabel } from '../src/renderer/src/lib/memory'

const m = (id: string, text: string, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({ id, text, scope: 'user', source: 'user', createdAt: `2026-10-${id.padStart(2, '0')}T00:00:00Z`, active: true, ...extra })
const items = [
  m('1', 'Reply in Chinese'),
  m('2', 'Use pnpm here', { scope: 'project', project: '/w/shop', source: 'agent' }),
  m('3', 'Deploy from release branches', { scope: 'project', project: '/w/infra', active: false }),
  m('4', 'Small commits', { updatedAt: '2026-10-30T00:00:00Z' }),
]
const res = (over: Partial<MemoryResponse> = {}): MemoryResponse => ({ enabled: true, memories: items, file: '/h/.ode/memory.json', max: { count: 200, chars: 500 }, instructions: { text: '', path: '/h/.ode/AGENTS.md', chars: 0, max: 20000 }, ...over })

describe('memory settings logic (BL-082)', () => {
  it('groups: this project, everywhere (newest first), other projects', () => {
    const g = groupMemories(items, '/w/shop')
    expect(g.map((x) => [x.key, x.title, x.items.map((i) => i.id)])).toEqual([
      ['project', 'This project · shop', ['2']],
      ['user', 'Everywhere', ['4', '1']],
      ['other', 'Other projects', ['3']],
    ])
    expect(groupMemories([items[0]!]).map((x) => x.key)).toEqual(['user'])
    expect(groupMemories([])).toEqual([])
  })
  it('filters on every word, text and project', () => {
    expect(filterMemories(items, 'PNPM').map((x) => x.id)).toEqual(['2'])
    expect(filterMemories(items, 'infra release').map((x) => x.id)).toEqual(['3'])
    expect(filterMemories(items, '  ')).toBe(items)
    expect(filterMemories(items, 'nothing')).toEqual([])
  })
  it('composer chip: count of memories this chat sees, or off', () => {
    expect(activeCount(res())).toBe(3)
    expect(memoryChip(res())).toMatchObject({ on: true, label: '3 memories' })
    expect(memoryChip(res({ memories: [items[0]!] }))?.label).toBe('1 memory')
    expect(memoryChip(res({ memories: [] }))?.label).toBe('Memory')
    expect(memoryChip(res({ enabled: false }))).toMatchObject({ on: false, label: 'Memory off' })
    expect(memoryChip(res({ enabled: false }), { memory: true, memoryOverride: true })?.on).toBe(true)
    expect(memoryChip(res(), { memory: false, memoryOverride: false })?.title).toMatch(/off for this chat/)
    expect(memoryChip(undefined)).toBeUndefined()
  })
  it('instructions editor state', () => {
    expect(instructionsState('a\n', 'a', 10)).toEqual({ dirty: false, over: false, count: '1 / 10' })
    expect(instructionsState('a\n', 'ab', 10).dirty).toBe(true)
    expect(instructionsState('', 'x'.repeat(11), 10).over).toBe(true)
    expect(instructionsState('', '', 20000).count).toBe('0 / 20,000')
  })
  it('labels', () => {
    expect(folderName('/w/shop/')).toBe('shop')
    expect(folderName('C:\\w\\shop')).toBe('shop')
    expect(sourceLabel({ source: 'agent' })).toBe('Saved by the agent')
    expect(sessionSwitchNote(true, undefined)).toMatch(/Follows/)
    expect(sessionSwitchNote(true, false)).toMatch(/Off for this chat/)
  })
})
