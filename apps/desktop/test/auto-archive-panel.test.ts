// @vitest-environment jsdom
// AR-a 自动归档 panel: the switch never turns on without the preview, the preview / archived / never-archived tabs,
// one-click restore and undo, keep; Chinese first-class; mounted without App.tsx lines; tokens only.
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import type { AutoArchivePreview, AutoArchiveResponse } from '@ode/server'
import { archivedRows, idleLabel, previewLine, REASON_ORDER, reasonChips, reasonLabel, statusLine } from '../src/renderer/src/lib/auto-archive'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { _resetLocale } from '../src/renderer/src/i18n'
const setLocale = (l: 'en' | 'zh-CN') => _resetLocale({ pref: l })
import { AutoArchivePanel } from '../src/renderer/src/ui/AutoArchive'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const src = path.resolve(import.meta.dirname, '../src/renderer/src')
const read = (rel: string) => fs.readFileSync(path.join(src, rel), 'utf8')

const base = (enabled: boolean): AutoArchiveResponse => ({ settings: { enabled, days: 30 }, limits: { min: 1, max: 365, default: 30 }, archived: 1, autoArchived: 0, keptByYou: 0 })
const preview: AutoArchivePreview = {
  days: 30,
  cutoff: '2026-10-13T00:00:00.000Z',
  scanned: 5,
  archiveCount: 2,
  keptCount: 2,
  archive: [
    { id: 'a', title: '旧的部署脚本', cwd: '/w/shop', lastActive: '2026-08-01T00:00:00.000Z', idleDays: 103 },
    { id: 'b', cwd: '/w/shop', lastActive: '2026-10-01T00:00:00.000Z', idleDays: 42 },
  ],
  kept: [
    { id: 'p', title: '置顶的', cwd: '/w/shop', lastActive: '2026-08-01T00:00:00.000Z', idleDays: 103, reasons: ['pinned'] },
    { id: 'k', title: '我要留着', cwd: '/w/shop', lastActive: '2026-09-01T00:00:00.000Z', idleDays: 72, reasons: ['kept', 'unread'] },
  ],
  reasons: { pinned: 1, kept: 1, unread: 1 },
  ms: 0.4,
}
function fakeClient() {
  const calls: string[] = []
  let info = base(false)
  const sessions: any[] = [{ id: 'm', cwd: '/w/shop', title: '手动归档的', archivedAt: '2026-11-01T00:00:00.000Z', createdAt: '', updatedAt: '' }]
  const client = {
    autoArchive: async () => (calls.push('get'), info),
    setAutoArchive: async (b: any) => {
      calls.push(`set:${JSON.stringify(b)}`)
      info = { ...info, settings: { ...info.settings, ...b } }
      if (b.enabled) {
        sessions.push({ id: 'a', cwd: '/w/shop', title: '旧的部署脚本', archivedAt: '2026-11-12T00:00:00.000Z', archivedBy: 'auto', createdAt: '', updatedAt: '' })
        info = { ...info, lastSweep: { at: '2026-11-12T00:00:00.000Z', by: 'switch', days: 30, scanned: 5, archived: 2, kept: 2, ms: 1.2, undoable: 1 } }
        return { ...info, swept: { archived: 2, kept: 2, ms: 1.2 } }
      }
      return info
    },
    autoArchivePreview: async (d?: number) => (calls.push(`preview:${d}`), preview),
    runAutoArchive: async () => (calls.push('run'), { ...info, swept: { archived: 0, kept: 2, ms: 1 } }),
    undoAutoArchive: async () => (calls.push('undo'), { ...info, restored: 1 }),
    restoreArchived: async (ids: string[]) => (calls.push(`restore:${ids.join(',')}`), { ...info, restored: ids.length }),
    keepFromAutoArchive: async (id: string, k: boolean) => (calls.push(`keep:${id}:${k}`), { id, keep: k }),
    listSessions: async () => sessions,
  }
  return { client, calls }
}
const flush = async () => {
  const { act } = await import('react')
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
}

describe('AR-a panel', () => {
  it('helpers: status, preview line, reason chips, archived rows (newest first, auto marked)', () => {
    setLocale('en')
    expect(statusLine(base(false))).toMatch(/^Off\. Nothing is archived/)
    expect(statusLine({ ...base(true), nextSweepAt: '2026-11-13T09:00:00.000Z' })).toMatch(/idle for 30 days.*next check/)
    expect(previewLine(preview)).toBe('Idle 30+ days: 2 would be archived, 2 stay · 5 chats checked in 0.4 ms')
    expect(reasonChips(preview).map((c) => c.reason)).toEqual(['pinned', 'kept'])
    expect(idleLabel(1)).toBe('1 day idle')
    const rows = archivedRows([
      { id: 'x', cwd: '/a/b', archivedAt: '2026-11-01T00:00:00Z', archivedBy: 'auto' } as any,
      { id: 'y', cwd: '/a/c', archivedAt: '2026-11-02T00:00:00Z', title: 'Y' } as any,
      { id: 'z', cwd: '/a/c' } as any,
      { id: 'child', cwd: '/a/c', archivedAt: '2026-11-03T00:00:00Z', parentId: 'y' } as any,
    ])
    expect(rows.map((r) => [r.id, r.auto, r.folder])).toEqual([['y', false, 'c'], ['x', true, 'b']])
  })

  it('every label is in Chinese', () => {
    setLocale('zh-CN')
    for (const r of REASON_ORDER) expect(reasonLabel(r)).not.toMatch(/[a-z]{3}/)
    expect(statusLine(base(false))).toBe('已关闭。你打开之前不会归档任何聊天。')
    const used = [...read('ui/AutoArchive.tsx').matchAll(/\bt(?:n)?\('([^']+)'/g), ...read('lib/auto-archive.ts').matchAll(/\bt(?:n)?\('([^']+)'/g)].map((m) => m[1]!)
    const missing = [...new Set(used)].filter((k) => !ZH_CN[k])
    expect(missing).toEqual([])
    setLocale('en')
  })

  it('turning on goes through the preview; restore, undo and keep are one click', async () => {
    setLocale('zh-CN')
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    const { client, calls } = fakeClient()
    let tab: any = 'archived'
    const render = () => root.render(createElement(AutoArchivePanel, { client: client as any, tab, onTab: (t: any) => ((tab = t), render()), onClose: () => {} }))
    await act(async () => render())
    await flush()
    expect(el.querySelector('[data-testid="aa-status"]')!.textContent).toContain('已关闭')
    expect(el.textContent).toContain('手动归档的')
    // the switch: shows the preview and asks; nothing is set yet
    await act(async () => (el.querySelector('[data-testid="aa-switch"]') as HTMLInputElement).click())
    await flush()
    expect(tab).toBe('preview')
    expect(calls.some((c) => c.startsWith('set:'))).toBe(false)
    expect((el.querySelector('[data-testid="aa-switch"]') as HTMLInputElement).checked).toBe(false) // still off until 开启
    expect(el.querySelector('[data-testid="aa-confirm-text"]')!.textContent).toContain('2 个聊天')
    expect(el.querySelector('[data-testid="aa-preview-list"]')!.textContent).toContain('旧的部署脚本')
    expect(el.textContent).toContain('闲置 103 天')
    await act(async () => (el.querySelector('[data-testid="aa-turn-on"]') as HTMLButtonElement).click())
    await flush()
    expect(calls).toContain('set:{"enabled":true,"days":30}')
    expect(el.querySelector('[data-testid="aa-note"]')!.textContent).toContain('2 个聊天移到了「已归档」')
    // keep one from the preview
    await act(async () => (el.querySelector('[data-testid="aa-keep"]') as HTMLButtonElement).click())
    await flush()
    expect(calls).toContain('keep:a:true')
    // archived tab: auto tag, restore, undo
    await act(async () => (el.querySelector('[data-testid="aa-tab-archived"]') as HTMLButtonElement).click())
    await flush()
    expect(el.querySelector('[data-testid="aa-archived-list"]')!.textContent).toContain('自动')
    await act(async () => (el.querySelector('[data-testid="aa-restore"]') as HTMLButtonElement).click())
    await flush()
    expect(calls.some((c) => c.startsWith('restore:'))).toBe(true)
    await act(async () => (el.querySelector('[data-testid="aa-undo"]') as HTMLButtonElement).click())
    await flush()
    expect(calls).toContain('undo')
    // never archived: reasons, and "allow archiving" only for the ones you kept
    await act(async () => (el.querySelector('[data-testid="aa-tab-kept"]') as HTMLButtonElement).click())
    await flush()
    expect(el.querySelector('[data-testid="aa-reasons"]')!.textContent).toContain('已置顶')
    expect(el.querySelectorAll('[data-testid="aa-unkeep"]')).toHaveLength(1)
    await act(async () => (el.querySelector('[data-testid="aa-unkeep"]') as HTMLButtonElement).click())
    await flush()
    expect(calls).toContain('keep:k:false')
    // turning off is one press
    await act(async () => (el.querySelector('[data-testid="aa-switch"]') as HTMLInputElement).click())
    await flush()
    expect(calls).toContain('set:{"enabled":false}')
    await act(async () => root.unmount())
    setLocale('en')
  })

  it('mounted without App.tsx lines; renderer imports only types from @ode/core; tokens only', () => {
    expect(read('App.tsx')).not.toContain('AutoArchive')
    expect(read('ui/RiskSwitches.tsx')).toContain('<AutoArchiveHost')
    for (const f of ['ui/AutoArchive.tsx', 'lib/auto-archive.ts']) expect(read(f)).not.toMatch(/from '@agent\/core'/)
    const css = read('ui/auto-archive.css')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
    expect((css.match(/border:\s*1px/g) ?? []).length).toBe(0)
  })
})
