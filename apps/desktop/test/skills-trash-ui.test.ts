// BL-395j: Skills library → Remove shows Undo + a "Recently removed" section with Restore / Delete for good
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { LibrarySkillSummary, SkillTrashEntry } from '@ode/server'
import { SkillsLibraryView } from '../src/renderer/src/ui/SkillsLibrary'
import { trashLine } from '../src/renderer/src/ui/SkillsTrash'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zh } from '../src/renderer/src/i18n/zh-CN'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  setLangPref('en')
  document.body.innerHTML = ''
})

const skill = (name: string): LibrarySkillSummary => ({ name, description: `${name} steps`, path: `/h/.ode/skills/${name}/SKILL.md`, layer: 'user', enabled: true, removable: true, editable: true })

function fakeClient() {
  let skills = [skill('weekly-report'), skill('lint-fix')]
  let trash: SkillTrashEntry[] = []
  const c = {
    skillLibrary: vi.fn(async () => ({ skills, importable: [] })),
    skillTrash: vi.fn(async () => ({ items: trash, max: 50, days: 30 })),
    removeSkill: vi.fn(async (_cwd: string, _scope: string, name: string) => {
      skills = skills.filter((s) => s.name !== name)
      const id = `${name}-20261109-070000`
      trash = [{ id, name, description: `${name} steps`, scope: 'user', removedAt: '2026-11-09T07:00:00Z', reason: 'removed', files: 1 }, ...trash]
      return { ok: true as const, trashed: { id, name } }
    }),
    restoreSkill: vi.fn(async (_cwd: string, id: string) => {
      const x = trash.find((e) => e.id === id)!
      trash = trash.filter((e) => e.id !== id)
      skills = [...skills, skill(x.name)]
      return { name: x.name, scope: 'user' as const }
    }),
    purgeTrashedSkill: vi.fn(async (_cwd: string, id: string) => {
      trash = trash.filter((e) => e.id !== id)
      return { ok: true as const }
    }),
  }
  return c
}

async function mount(c: ReturnType<typeof fakeClient>, onNote = vi.fn(), onChanged = vi.fn()) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  await act(async () => root.render(createElement(SkillsLibraryView, { client: c as any, cwd: '/p', onChanged, onNote, onUse: () => {} })))
  const click = async (el: Element | null) => {
    expect(el).toBeTruthy()
    await act(async () => (el as HTMLElement).click())
    await act(async () => {})
  }
  return { box, click, onNote, onChanged }
}

describe('BL-395j skills trash UI', () => {
  it('Remove → Undo bar + open Recently removed; Undo restores; Restore / Delete for good (two clicks)', async () => {
    const c = fakeClient()
    const { box, click, onNote, onChanged } = await mount(c)
    expect(box.querySelector('[data-testid="skl-trash"]')).toBeNull()
    await click(box.querySelector('[aria-label="Remove weekly-report"]'))
    expect(c.removeSkill).toHaveBeenCalledWith('/p', 'user', 'weekly-report')
    expect(box.querySelector('[data-testid="skl-undo"]')?.textContent).toContain('Removed weekly-report — it is in Recently removed below')
    const sec = box.querySelector('[data-testid="skl-trash"]')!
    expect(sec.textContent).toContain('Recently removed')
    expect(sec.querySelector('[data-trash-id="weekly-report-20261109-070000"]')?.textContent).toMatch(/Your skills · Removed 2026-11-0\d/)
    await click(box.querySelector('[data-act="undo-remove"]'))
    expect(c.restoreSkill).toHaveBeenCalledWith('/p', 'weekly-report-20261109-070000')
    expect(onNote).toHaveBeenLastCalledWith('Restored skill weekly-report')
    expect(onChanged).toHaveBeenCalled()
    expect(box.querySelector('[data-testid="skl-undo"]')).toBeNull()
    expect(box.querySelector('[data-testid="skl-trash"]')).toBeNull()
    expect(box.querySelector('[data-skill="weekly-report"]')).toBeTruthy()

    await click(box.querySelector('[aria-label="Remove lint-fix"]'))
    await click(box.querySelector('[data-act="purge-skill"]'))
    expect(c.purgeTrashedSkill).not.toHaveBeenCalled()
    await click(box.querySelector('[data-act="purge-skill-sure"]'))
    expect(c.purgeTrashedSkill).toHaveBeenCalledWith('/p', 'lint-fix-20261109-070000')
    expect(box.querySelector('[data-testid="skl-trash"]')).toBeNull()
    expect(box.querySelector('[data-testid="skl-undo"]')).toBeNull()
  })

  it('collapsed until opened; an old server without the trash route still shows the library; zh', async () => {
    const c = fakeClient()
    await c.removeSkill('/p', 'user', 'lint-fix')
    const { box, click } = await mount(c)
    expect(box.querySelector('[data-testid="skl-trash"] .skl-list')).toBeNull()
    await click(box.querySelector('[data-testid="skl-trash-toggle"]'))
    expect(box.querySelector('[data-testid="skl-trash"] [data-act="restore-skill"]')).toBeTruthy()
    const old = fakeClient()
    old.skillTrash.mockRejectedValue(new Error('404'))
    const m = await mount(old)
    expect(m.box.querySelectorAll('[data-skill="weekly-report"]').length).toBe(1)
    setLangPref('zh-CN')
    expect(trashLine({ id: 'a-20261109-070000', name: 'a', description: '', scope: 'project', removedAt: '2026-11-09T07:00:00Z', reason: 'replaced', files: 1 })).toMatch(/^此项目 · 2026-11-0\d \d\d:00 被替换$/)
    for (const k of ['Recently removed', 'Removed or replaced skills, kept {days} days — put one back where it was', 'Delete for good?', 'Restored skill {name}', 'Removed {name} — it is in Recently removed below', 'Removed {time}', 'Replaced {time}']) expect((zh as Record<string, string>)[k]).toBeTruthy()
  })
})
