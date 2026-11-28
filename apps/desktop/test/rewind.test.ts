import { describe, expect, it } from 'vitest'
import { defaultMode, FILE_BADGE, isNoop, modeOptions, relPath, REWIND_MODES, rewindSummary } from '../src/renderer/src/lib/rewind'

const plan = {
  files: [
    { path: '/p/src/a.ts', action: 'restore' as const },
    { path: '/p/src/new.ts', action: 'delete' as const },
    { path: '/p/big.bin', action: 'unavailable' as const },
  ],
  messagesRemoved: 7,
  irreversible: [{ tool: 'Bash', summary: 'npm test', index: 3 }],
}

describe('rewind dialog logic', () => {
  it('maps modes to options', () => {
    expect(modeOptions('both')).toEqual({ code: true, conversation: true })
    expect(modeOptions('code')).toEqual({ code: true, conversation: false })
    expect(modeOptions('conversation')).toEqual({ code: false, conversation: true })
    expect(REWIND_MODES.map((m) => m.id)).toEqual(['both', 'conversation', 'code'])
  })
  it('defaults to conversation-only when no file can be restored', () => {
    expect(defaultMode(plan)).toBe('both')
    expect(defaultMode({ files: [] })).toBe('conversation')
    expect(defaultMode({ files: [{ path: '/x', action: 'unavailable' }] })).toBe('conversation')
  })
  it('summarises what confirming does', () => {
    expect(rewindSummary(plan, 'both')).toBe('Restore 2 files, remove 7 messages.')
    expect(rewindSummary(plan, 'code')).toBe('Restore 2 files, keep the conversation.')
    expect(rewindSummary(plan, 'conversation')).toBe('Remove 7 messages.')
    expect(rewindSummary({ files: [plan.files[0]!], messagesRemoved: 1, irreversible: [] }, 'both')).toBe('Restore 1 file, remove 1 message.')
  })
  it('detects a no-op choice', () => {
    expect(isNoop({ files: [], messagesRemoved: 4 }, 'code')).toBe(true)
    expect(isNoop({ files: [], messagesRemoved: 4 }, 'both')).toBe(false)
    expect(isNoop(plan, 'code')).toBe(false)
  })
  it('shows paths relative to the session folder', () => {
    expect(relPath('/p/src/a.ts', '/p')).toBe('src/a.ts')
    expect(relPath('/p/src/a.ts', '/p/')).toBe('src/a.ts')
    expect(relPath('/other/a.ts', '/p')).toBe('/other/a.ts')
    expect(relPath('C:\\p\\a.ts', 'C:\\p')).toBe('a.ts')
    expect(relPath('/p/a', undefined)).toBe('/p/a')
  })
  it('has a badge for every action', () => {
    for (const a of ['restore', 'delete', 'recreate', 'unchanged', 'unavailable'] as const) expect(FILE_BADGE[a].label).toBeTruthy()
  })
})
