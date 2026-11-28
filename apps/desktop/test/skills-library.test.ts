import { describe, expect, it } from 'vitest'
import { chatSourceForSkill, filterLibrary, groupByLayer, importPreviewLine, LAYER_ORDER, skillMetaLine } from '../src/renderer/src/lib/skills-library'
import type { LibrarySkillSummary } from '@ode/server'

const sk = (o: Partial<LibrarySkillSummary> & Pick<LibrarySkillSummary, 'name' | 'layer'>): LibrarySkillSummary => ({
  description: o.description ?? '',
  path: o.path ?? '/x',
  enabled: o.enabled ?? true,
  removable: o.removable ?? false,
  editable: o.editable ?? (o.layer === 'user' || o.layer === 'project'),
  ...o,
})

describe('skills library helpers (BL-382a)', () => {
  it('groups in layer order and filters by query', () => {
    const list = [sk({ name: 'a', layer: 'builtin' }), sk({ name: 'b', layer: 'project' }), sk({ name: 'c', layer: 'user', description: 'weekly report' })]
    expect(groupByLayer(list).map((g) => g.layer)).toEqual(['project', 'user', 'builtin'])
    expect(LAYER_ORDER).toContain('claude-user')
    expect(filterLibrary(list, 'WEEK').map((s) => s.name)).toEqual(['c'])
    expect(filterLibrary(list, 'project').map((s) => s.name)).toEqual(['b'])
  })
  it('summarises an import preview', () => {
    expect(importPreviewLine({ name: 'x', description: '', dir: '/d', files: 1, bytes: 500, scripts: [], warnings: [], exists: [] })).toMatch(/1 file/)
    expect(importPreviewLine({ name: 'x', description: '', dir: '/d', files: 3, bytes: 4096, scripts: ['a.sh'], warnings: [], exists: ['user'] })).toMatch(/script/)
  })
})


describe('skills library polish (BL-386)', () => {
  it('formats version and updatedAt', () => {
    expect(skillMetaLine({})).toBeUndefined()
    expect(skillMetaLine({ version: 2 })).toBe('v2')
    expect(skillMetaLine({ version: 3, updatedAt: '2026-11-06T17:00:00.000Z' })).toMatch(/^v3 · /)
  })
  it('prefers selection, else last finished assistant reply', () => {
    expect(chatSourceForSkill({ selection: '  pick me  ', items: [{ kind: 'assistant', text: 'nope' }] })).toBe('pick me')
    expect(
      chatSourceForSkill({
        items: [
          { kind: 'user', text: 'hi' },
          { kind: 'assistant', text: 'first' },
          { kind: 'assistant', streaming: true, text: 'partial' },
          { kind: 'assistant', text: '  last reply  ' },
        ],
      }),
    ).toBe('last reply')
    expect(chatSourceForSkill({ items: [] })).toBe('')
  })
})
