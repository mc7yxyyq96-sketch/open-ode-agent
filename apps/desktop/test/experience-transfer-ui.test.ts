// BL-181: desktop Experience page — Export ▾ / Import preview / Imported badge
// @vitest-environment jsdom
import type { ExperienceEntry, ExperienceImportResponse, ExperienceResponse } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { _resetLocale } from '../src/renderer/src/i18n'
import {
  experienceExportChoices,
  experienceExportName,
  experienceExportQuery,
  experienceImportNote,
  experienceImportSummary,
  experienceSkipReason,
  importedBadge,
  importedRunsLabel,
  noFolderCount,
} from '../src/renderer/src/lib/experience'
import { ExperiencePanel } from '../src/renderer/src/ui/Experience'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => (_resetLocale({ pref: 'en' }), (document.body.innerHTML = '')))

const CWD = '/w/shop'
const e = (id: string, extra: Partial<ExperienceEntry> = {}): ExperienceEntry => ({
  id,
  kind: 'rule',
  title: `Lesson ${id}`,
  text: `text ${id}`,
  scope: 'user',
  status: 'active',
  runs: 3,
  ready: false,
  evidence: [],
  uses: { count: 0, sessions: [] },
  history: [],
  canUndo: false,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-02T00:00:00Z',
  ...extra,
})
const items = [e('a'), e('b', { scope: 'project', project: '/w/infra', applies: false }), e('c', { status: 'candidate', runs: 1 }), e('d', { status: 'candidate', runs: 2, ready: true, imported: { at: '2026-10-30T00:00:00Z', runs: 4, status: 'active' } })]
const report = (o: Partial<ExperienceImportResponse> = {}): ExperienceImportResponse => ({
  format: 'ode-agent',
  dryRun: true,
  found: 5,
  added: [e('n1', { status: 'candidate', runs: 4, ready: true, imported: { at: 'x', runs: 4, status: 'active' } }), e('n2', { status: 'candidate', runs: 0, kind: 'skill', imported: { at: 'x', runs: 0, status: 'candidate' } })],
  ready: 1,
  skipped: [
    { title: 'Use pnpm', at: 2, code: 'have', reason: 'already' },
    { title: 'Use yarn', at: 3, code: 'deleted', reason: 'deleted' },
    { title: 'Shop v2 API', at: 4, code: 'no-folder', reason: 'no folder' },
  ],
  total: 4,
  max: 200,
  ...o,
})

describe('experience transfer helpers (BL-181)', () => {
  it('export choices, query and file name', () => {
    const c = experienceExportChoices(items, CWD)
    expect(c.map((x) => [x.pick, x.n])).toEqual([
      ['active', 2],
      ['here', 1],
      ['all', 4],
    ])
    expect(experienceExportChoices(items).map((x) => x.pick)).toEqual(['active', 'all'])
    expect(experienceExportQuery('here', CWD)).toMatchObject({ cwd: CWD })
    expect(experienceExportName(new Date('2026-10-31T12:00:00'))).toBe('ode-agent-lessons-2026-10-31.json')
  })

  it('preview summary, skip reasons, runs labels, badge and note (en + zh)', () => {
    const r = report()
    const s = experienceImportSummary(r, true)
    expect(s.title).toBe('2 new lessons · 1 ready to approve')
    expect(s.action).toBe('Add 2 and approve 1')
    expect(s.canImport).toBe(true)
    expect(experienceImportSummary(r, false).action).toBe('Add 2 lessons')
    expect(experienceImportSummary(report({ added: [], ready: 0 }), false)).toMatchObject({ title: 'Nothing new to add', canImport: false })
    expect(noFolderCount(r)).toBe(1)
    expect(experienceSkipReason('deleted')).toBe('You deleted it before')
    expect(importedRunsLabel(4, 2)).toBe('Ready · 4 runs there')
    expect(importedRunsLabel(1, 2)).toBe('1 run there')
    expect(importedRunsLabel(0, 2)).toBe('no runs there yet')
    expect(importedBadge(items[3]!)).toBe('Imported · 4 runs there')
    expect(importedBadge(items[0]!)).toBeFalsy()
    expect(experienceImportNote(report({ dryRun: false, approved: ['n1'] }))).toContain('1 approved')
    expect(experienceImportNote(report({ dryRun: false }))).toBe('Added 2 lessons to review. Nothing is used until you approve them.')
    _resetLocale({ pref: 'zh-CN' })
    expect(experienceImportSummary(r, true).title).toBe('2 条新经验 · 1 条可以批准')
    expect(experienceSkipReason('no-folder')).toBe('它的项目文件夹不在这台电脑上')
    expect(importedBadge(items[3]!)).toBe('已导入 · 在那边成功 4 次')
    expect(experienceExportChoices(items, CWD)[0]!.title).toBe('正在使用的经验')
  })
})

describe('ExperiencePanel export / import (BL-181)', () => {
  async function mount() {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const data: ExperienceResponse = { enabled: true, memoryEnabled: true, minRuns: 2, items, tombstones: [], file: '/h/.ode/experience.json' }
    const client = {
      experience: vi.fn(async () => data),
      exportExperience: vi.fn(async () => ({ format: 'ode-agent-experience', version: 1, lessons: [{ title: 'x' }] })),
      importExperience: vi.fn(async (b: any) => (b.dryRun ? report({ into: b.into } as any) : report({ dryRun: false, approved: b.approve ? ['n1'] : undefined }))),
    }
    const saveFile = vi.fn(async () => '/h/lessons.json')
    ;(window as any).agent = { saveFile }
    const onNote = vi.fn()
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => createRoot(el).render(createElement(ExperiencePanel, { client: client as any, cwd: CWD, home: '/h', onNote })))
    const click = async (sel: string) => {
      const b = el.querySelector(sel) as HTMLElement
      expect(b, sel).toBeTruthy()
      await act(async () => b.click())
    }
    return { el, client, saveFile, onNote, click, act }
  }

  it('shows the imported badge and exports privately with counts', async () => {
    const { el, client, saveFile, onNote, click } = await mount()
    expect(el.querySelector('[data-id="d"] .exp-imported.ready')?.textContent).toContain('Imported · 4 runs there')
    expect(el.querySelector('[data-id="a"] .exp-imported')).toBeNull()
    await click('.exp-export')
    const menu = el.querySelector('.exp-export-menu')!
    expect([...menu.querySelectorAll('[data-pick]')].map((b) => b.getAttribute('data-pick'))).toEqual(['active', 'here', 'all'])
    await click('[data-pick="here"]')
    expect(client.exportExperience).toHaveBeenCalledWith(expect.objectContaining({ cwd: CWD }))
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'json', private: true }))
    expect(onNote.mock.calls[0]![0]).toContain('Exported 1 lesson to /h/lessons.json')
  })

  it('previews an import, puts lessons into this folder, approves the ready ones', async () => {
    const { el, client, onNote, click, act } = await mount()
    const input = el.querySelector('[data-testid="exp-import-file"]') as HTMLInputElement
    const file = new File(['{"lessons":[]}'], 'lessons.json', { type: 'application/json' })
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(client.importExperience).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true, cwd: CWD }))
    const box = el.querySelector('.exp-import')!
    expect(box.querySelectorAll('li[data-title]').length).toBeGreaterThanOrEqual(2)
    expect(box.querySelector('[data-code="deleted"]')).toBeTruthy()
    await click('.exp-import-into input')
    expect(client.importExperience).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true, into: CWD }))
    await click('[data-approve="ready"]')
    expect(el.querySelector('[data-approve="ready"]')!.getAttribute('aria-checked')).toBe('true')
    expect(el.querySelector('.exp-import-go')!.textContent).toContain('Add 2 and approve 1')
    await click('.exp-import-go')
    const last = client.importExperience.mock.calls.at(-1)![0] as any
    expect(last).toMatchObject({ into: CWD, approve: true, cwd: CWD })
    expect(last.dryRun).toBeUndefined()
    expect(onNote.mock.calls.at(-1)![0]).toContain('1 approved')
    expect(el.querySelector('.exp-import')).toBeNull()
  })
})
