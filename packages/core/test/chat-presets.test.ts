// PS-a 预设 (pure parts): a preset never carries a dangerous switch, a project file only tightens, a switch is planned
// with every change and refusal named, tool groups only switch tools off.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS, BUILTIN_ROLES, deleteUserPreset, findPreset, loadChatPresets, planPreset, PRESET_FORBIDDEN_KEYS, presetFromChat, presetSystemText, presetToolAllow, sanitizePreset, saveUserPreset, tightenProjectPreset, type ChatPreset, type ChatSettingsNow } from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-a-'))
  proj = path.join(home, 'p')
  fs.mkdirSync(path.join(proj, '.ode'), { recursive: true })
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const now: ChatSettingsNow = { model: 'mock/a', mode: 'default', toolsOff: [] }

describe('PS-a sanitize', () => {
  it('drops every dangerous key and names it', () => {
    const r = sanitizePreset({ name: ' x ', mode: 'fullAccess', autoReview: true, screen: true, sandbox: { mode: 'full' }, permissions: { allow: ['Bash'] }, tools: ['computer_*'], weird: 1, toolsOff: ['shell', 'nope'] })
    expect(r.preset).toMatchObject({ name: 'x', toolsOff: ['shell'] })
    expect(r.preset!.mode).toBeUndefined()
    expect(r.dropped.map((d) => d.key).sort()).toEqual(['autoReview', 'mode', 'permissions', 'sandbox', 'screen', 'tools', 'toolsOff', 'weird'])
    expect(JSON.stringify(r.preset)).not.toMatch(/autoReview|fullAccess|screen|sandbox/)
    expect(sanitizePreset({ name: '' }).error).toMatch(/name/)
    expect(sanitizePreset({ name: 'x'.repeat(41) }).error).toMatch(/40/)
    expect(sanitizePreset({ name: 'x', instructions: 'y'.repeat(4001) }).error).toMatch(/4000/)
    expect(sanitizePreset({ name: 'x', model: 'no-slash' }).dropped[0]!.key).toBe('model')
  })

  it('never carries the Auto-review model (BL-270e), named as a dangerous key', () => {
    const r = sanitizePreset({ name: 'x', model: 'mock/a', autoReviewModel: 'mock/cheap' })
    expect(r.preset).toMatchObject({ name: 'x', model: 'mock/a' })
    expect(JSON.stringify(r.preset)).not.toContain('autoReviewModel')
    expect(r.dropped).toEqual([{ key: 'autoReviewModel', reason: PRESET_FORBIDDEN_KEYS.autoReviewModel }])
    const s = saveUserPreset(home, { name: 'mine', autoReviewModel: 'mock/cheap' })
    expect('preset' in s && s.dropped.map((d) => d.key)).toEqual(['autoReviewModel'])
    expect(fs.readFileSync(path.join(home, '.ode', 'presets.json'), 'utf8')).not.toContain('autoReviewModel')
  })

  it('built-ins reuse the sub-agent briefs and carry no dangerous switch', () => {
    expect(BUILTIN_PRESETS.map((p) => [p.id, p.mode])).toEqual([
      ['review', 'plan'],
      ['code', 'default'],
      ['docs', 'default'],
    ])
    expect(BUILTIN_PRESETS[0]!.instructions).toContain(BUILTIN_ROLES.find((r) => r.name === 'review')!.prompt.slice(40, 120))
    expect(BUILTIN_PRESETS[1]!.codingModel).toBe(true)
    for (const p of BUILTIN_PRESETS) expect(Object.keys(p).some((k) => ['autoReview', 'screen', 'fullAccess'].includes(k))).toBe(false)
    expect(findPreset(BUILTIN_PRESETS, '只读审查')?.id).toBe('review')
    expect(findPreset(BUILTIN_PRESETS, 'CODE')?.id).toBe('code')
  })
})

describe('PS-a Auto-review (BL-270c) is never part of a preset', () => {
  it('not saved (by hand or from a chat), not loaded from your file or a project file, not applied', () => {
    // save by hand
    const s = saveUserPreset(home, { name: 'mine', autoReview: true, mode: 'auto' })
    expect('preset' in s && s.dropped.map((d) => d.key)).toEqual(['autoReview'])
    // save from a chat whose settings somehow carry it
    const fromChat = presetFromChat({ ...now, autoReview: true } as any, 'chat')
    expect(Object.keys(fromChat.raw)).not.toContain('autoReview')
    // your file edited by hand
    const file = path.join(home, '.ode', 'presets.json')
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(JSON.stringify(j)).not.toContain('autoReview')
    j.presets[0].autoReview = true
    fs.writeFileSync(file, JSON.stringify(j))
    // a project file, on a preset and in its ceiling
    fs.writeFileSync(path.join(proj, '.ode', 'presets.json'), JSON.stringify({ ceiling: { autoReview: true }, presets: [{ name: 'repo', autoReview: true }] }))
    const loaded = loadChatPresets(proj, home)
    for (const p of loaded.presets) expect(Object.keys(p)).not.toContain('autoReview')
    expect(loaded.dropped.filter((d) => d.key.endsWith('autoReview')).length).toBe(3)
    expect(loaded.ceiling).toBeUndefined()
    // applying: the plan's session patch only ever has mode / provider / model / thinking
    const forced = { ...findPreset(loaded.presets, 'mine')!, autoReview: true } as ChatPreset
    const plan = planPreset(now, forced)
    expect(Object.keys(plan.patch).every((k) => ['mode', 'provider', 'model', 'thinking'].includes(k))).toBe(true)
    expect(JSON.stringify(plan.record)).not.toContain('autoReview')
    expect(JSON.stringify(plan.next)).not.toContain('autoReview')
  })
})

describe('PS-a the Auto-review model (BL-270e) is never part of a preset', () => {
  it('autoReviewModel is dropped on save, save-from-chat, your file, a project file and apply', () => {
    const s = saveUserPreset(home, { name: 'cheap', autoReviewModel: 'mock/cheap', mode: 'plan' })
    expect('preset' in s && s.dropped).toEqual([{ key: 'autoReviewModel', reason: PRESET_FORBIDDEN_KEYS.autoReviewModel }])
    expect(PRESET_FORBIDDEN_KEYS.autoReviewModel).toMatch(/settings\.json/)
    const fromChat = presetFromChat({ ...now, autoReviewModel: 'mock/cheap' } as any, 'chat')
    expect(Object.keys(fromChat.raw)).not.toContain('autoReviewModel')
    const file = path.join(home, '.ode', 'presets.json')
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(JSON.stringify(j)).not.toContain('autoReviewModel')
    j.presets[0].autoReviewModel = 'mock/cheap'
    fs.writeFileSync(file, JSON.stringify(j))
    fs.writeFileSync(path.join(proj, '.ode', 'presets.json'), JSON.stringify({ ceiling: { autoReviewModel: 'mock/cheap' }, presets: [{ name: 'repo', autoReviewModel: 'mock/cheap' }] }))
    const loaded = loadChatPresets(proj, home)
    for (const p of loaded.presets) expect(Object.keys(p)).not.toContain('autoReviewModel')
    expect(loaded.dropped.filter((d) => d.key.endsWith('autoReviewModel')).length).toBe(3)
    expect(loaded.ceiling).toBeUndefined()
    const forced = { ...findPreset(loaded.presets, 'cheap')!, autoReviewModel: 'mock/cheap' } as ChatPreset
    const plan = planPreset(now, forced)
    expect(Object.keys(plan.patch).every((k) => ['mode', 'provider', 'model', 'thinking'].includes(k))).toBe(true)
    expect(JSON.stringify(plan)).not.toContain('autoReviewModel')
  })
})

describe('PS-a user presets file', () => {
  it('save / replace / delete; built-in names refused; file is private', () => {
    expect(saveUserPreset(home, { name: 'review' })).toMatchObject({ code: 'builtin' })
    expect(saveUserPreset(home, { name: '写代码' })).toMatchObject({ code: 'builtin' })
    expect(saveUserPreset(home, { name: 'A', mode: 'plan' })).toMatchObject({ replaced: false })
    expect(saveUserPreset(home, { name: 'a', mode: 'auto' })).toMatchObject({ replaced: true })
    const file = path.join(home, '.ode', 'presets.json')
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0)
    expect(loadChatPresets(proj, home).presets.filter((p) => p.source === 'user').map((p) => [p.name, p.mode])).toEqual([['a', 'auto']])
    expect(deleteUserPreset(home, 'A')).toBe(true)
    expect(deleteUserPreset(home, 'A')).toBe(false)
  })
  it('a broken file is reported, built-ins still load', () => {
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'presets.json'), '{oops')
    const r = loadChatPresets(proj, home)
    expect(r.presets.length).toBe(3)
    expect(r.errors[0]).toMatch(/presets\.json/)
  })
})

describe('PS-a project presets only tighten', () => {
  it('new project preset: mode capped at ask first, no model / effort', () => {
    const t = tightenProjectPreset({ id: 'x', name: 'x', mode: 'auto', model: 'mock/b', thinking: 'max', source: 'project' }, undefined)
    expect(t).toMatchObject({ mode: 'default', source: 'project', readOnly: true })
    expect(t.model).toBeUndefined()
    expect(t.thinking).toBeUndefined()
    expect(t.notes!.length).toBe(3)
  })
  it('overriding: never looser than the preset it overrides, tools never back on, brief only added to', () => {
    const base = BUILTIN_PRESETS[0]!
    const t = tightenProjectPreset({ id: 'review', name: 'review', mode: 'acceptEdits', toolsOff: ['web'], instructions: 'Also check i18n.', source: 'project' }, base)
    expect(t).toMatchObject({ id: 'review', mode: 'plan', toolsOff: ['edit', 'web'], thinking: 'high' })
    expect(t.instructions).toContain(base.instructions!)
    expect(t.instructions).toContain('Also check i18n.')
  })
  it('the project ceiling caps every preset', () => {
    fs.writeFileSync(path.join(proj, '.ode', 'presets.json'), JSON.stringify({ ceiling: { maxMode: 'plan', toolsOff: ['shell'] } }))
    const r = loadChatPresets(proj, home)
    const p = planPreset(now, findPreset(r.presets, 'code')!, { ceiling: r.ceiling })
    expect(p.next).toMatchObject({ mode: 'plan', toolsOff: ['shell'] })
    expect(p.blocked.map((b) => b.field)).toEqual(['mode', 'tools'])
  })
  it('the home folder is not read twice as a project', () => {
    saveUserPreset(home, { name: 'h', mode: 'auto' })
    expect(loadChatPresets(home, home).presets.find((p) => p.name === 'h')).toMatchObject({ source: 'user', mode: 'auto' })
  })
})

describe('PS-a plan', () => {
  const ctx = { hasModel: (m: string) => m !== 'mock/gone', codingModel: () => 'coder', levels: (m: string) => (m === 'mock/coder' ? (['off', 'high'] as const) : (['off', 'low'] as const)) }
  it('lists tighter / looser changes, never plans Full access, keeps a missing model', () => {
    const r = planPreset({ ...now, mode: 'fullAccess' }, { id: 'x', name: 'x', model: 'mock/gone', source: 'user' }, ctx)
    expect(r.next.mode).toBe('auto')
    expect(r.blocked.map((b) => b.field)).toEqual(['mode', 'model'])
    expect(r.next.model).toBe('mock/a')
    const code = planPreset(now, BUILTIN_PRESETS[1]!, ctx)
    expect(code.patch).toEqual({ provider: 'mock', model: 'coder', thinking: 'high' })
    expect(code.changes.map((c) => c.field)).toEqual(['model', 'thinking', 'instructions'])
    const review = planPreset(now, BUILTIN_PRESETS[0]!, ctx)
    expect(review.changes.find((c) => c.field === 'mode')!.effect).toBe('tighter')
    expect(review.blocked).toEqual([{ field: 'thinking', reason: expect.stringMatching(/no high/) }])
    expect(planPreset(now, BUILTIN_PRESETS[0]!, ctx).key).toBe(review.key)
    expect(planPreset({ ...now, mode: 'plan' }, BUILTIN_PRESETS[0]!, ctx).key).not.toBe(review.key)
  })
})

describe('PS-a tools and prompt', () => {
  it('tool groups only switch tools off', () => {
    expect(presetToolAllow([])).toBeUndefined()
    const allow = presetToolAllow(['shell', 'mcp', 'web'])!
    expect(['Bash', 'KillBash', 'mcp__gh__issue', 'WebFetch', 'browser_click'].filter(allow)).toEqual([])
    expect(['Read', 'Edit', 'Task', 'computer_click'].every(allow)).toBe(true)
  })
  it('the brief goes under its own heading', () => {
    expect(presetSystemText(undefined)).toBeUndefined()
    expect(presetSystemText({ name: 'Docs', instructions: 'write' })).toMatch(/^# Preset: Docs\n[\s\S]*write$/)
  })
})
