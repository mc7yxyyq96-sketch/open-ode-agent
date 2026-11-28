import { describe, expect, it } from 'vitest'
import {
  QUICK_ASK_ACCELERATOR,
  attachedPathsNote,
  attachmentsLabel,
  classifyDropPath,
  parseArgvPaths,
  quickAskChrome,
  quickAskHotkeyLabel,
  quickTrayItems,
} from '../src/shared/quick-ask'
import { ZH_CN as zh } from '../src/renderer/src/i18n/zh-CN'
import { _resetLocale, t } from '../src/renderer/src/i18n'

describe('quick ask helpers', () => {
  it('keeps the global accelerator stable', () => {
    expect(QUICK_ASK_ACCELERATOR).toBe('CommandOrControl+Shift+Space')
    expect(quickAskHotkeyLabel(QUICK_ASK_ACCELERATOR, 'darwin')).toMatch(/⌘/)
    expect(quickAskHotkeyLabel(QUICK_ASK_ACCELERATOR, 'linux')).toMatch(/Ctrl/)
  })

  it('classifies dropped paths and argv files', () => {
    expect(classifyDropPath('/tmp/note.txt')).toEqual({ path: '/tmp/note.txt', kind: 'file' })
    expect(classifyDropPath('/tmp/pic.PNG')).toEqual({ path: '/tmp/pic.PNG', kind: 'image' })
    expect(classifyDropPath('/tmp/proj', true)).toEqual({ path: '/tmp/proj', kind: 'folder' })
    expect(classifyDropPath('')).toBeNull()
    expect(classifyDropPath('relative/path')).toEqual({ path: 'relative/path', kind: 'file' })
    expect(parseArgvPaths(['electron', '/app/Ode Agent', '--flag', '/home/u/a.md', 'https://x', '/home/u/a.md', 'not-abs'])).toEqual([
      '/home/u/a.md',
    ])
    expect(parseArgvPaths(['C:\\Ode Agent\\Ode Agent.exe', 'C:\\Users\\a\\b.txt'], (p) => /^[A-Za-z]:[\\/]/.test(p))).toEqual(['C:\\Users\\a\\b.txt'])
  })

  it('builds attachment notes and tray quick actions in both languages', () => {
    const note = attachedPathsNote(
      [
        { path: '/a/b.png', kind: 'image' },
        { path: '/a/dir', kind: 'folder' },
      ],
      'zh-CN',
    )
    expect(note).toMatch(/附带路径/)
    expect(note).toContain('/a/b.png')
    expect(note).toContain('/a/dir/')
    expect(attachmentsLabel(2, 'en')).toBe('2 attachments')
    expect(attachmentsLabel(1, 'zh-CN')).toBe('1 个附件')
    expect(quickTrayItems('en').map((i) => i.id)).toEqual(['ask', 'new-chat', 'shortcuts'])
    expect(quickTrayItems('zh-CN').map((i) => i.label)).toEqual(['问 Open Ode Agent…', '新建助手对话', '键盘快捷键'])
  })

  it('exposes mini-window chrome copy and the shortcut-sheet string', () => {
    const en = quickAskChrome('en', true, 'linux')
    expect(en.title).toBe('Quick ask')
    expect(en.hint).toMatch(/Ctrl\+Shift\+Space/)
    const zhChrome = quickAskChrome('zh-CN', false, 'linux')
    expect(zhChrome.send).toBe('发送')
    expect(zhChrome.drop).toMatch(/拖入/)
    expect(zhChrome.hint).toMatch(/Ctrl\+Shift\+Space/)
    _resetLocale({ pref: 'en' })
    expect(t('Ask Open Ode Agent from anywhere')).toBe('Ask Open Ode Agent from anywhere')
    _resetLocale({ pref: 'zh-CN' })
    expect(t('Ask Open Ode Agent from anywhere')).toBe('随处问 Open Ode Agent')
    expect((zh as Record<string, string>)['Ask Open Ode Agent from anywhere']).toBeTruthy()
  })
})
