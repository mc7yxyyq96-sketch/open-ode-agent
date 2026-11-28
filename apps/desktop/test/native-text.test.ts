import { describe, expect, it } from 'vitest'
import { appMenuTemplate, getNativeLocale, NATIVE_ZH, nativeLocale, nativeText, nt, setNativeLocale, type NativeMenuItem } from '../src/shared/native-text'
import { placeholders } from '../src/renderer/src/i18n'

const labels = (m: NativeMenuItem[]) => m.map((i) => i.label)
const roles = (m: NativeMenuItem[]): string[] => m.flatMap((i) => [...(i.role ? [i.role] : []), ...roles(i.submenu ?? [])])

describe('native text', () => {
  it('maps any Chinese tag to zh-CN, everything else to English', () => {
    expect(nativeLocale('zh-CN')).toBe('zh-CN')
    expect(nativeLocale('zh')).toBe('zh-CN')
    expect(nativeLocale('zh_TW')).toBe('zh-CN')
    expect(nativeLocale('en-US')).toBe('en')
    expect(nativeLocale('zhx')).toBe('en')
    expect(nativeLocale(undefined)).toBe('en')
    expect(nativeLocale(42)).toBe('en')
  })
  it('translates and fills placeholders', () => {
    expect(nativeText('en', 'Quit {app}', { app: 'Open Ode Agent' })).toBe('Quit Open Ode Agent')
    expect(nativeText('zh-CN', 'Quit {app}', { app: 'Open Ode Agent' })).toBe('退出 Open Ode Agent')
    expect(nativeText('zh-CN', 'Not in the table')).toBe('Not in the table')
    expect(nativeText('zh-CN', '{file}, {line} and {col} are filled in. The program runs directly (no shell).')).toContain('{file}、{line} 和 {col}')
  })
  it('keeps placeholders identical in the Chinese table', () => {
    expect(Object.entries(NATIVE_ZH).filter(([en, zh]) => placeholders(en).join() !== placeholders(zh).join())).toEqual([])
  })
  it('the current language is set by the renderer', () => {
    expect(setNativeLocale('zh-CN')).toBe('zh-CN')
    expect(getNativeLocale()).toBe('zh-CN')
    expect(nt('Choose a working directory')).toBe('选择工作目录')
    expect(nt('Save page as PDF')).toBe('将网页存储为 PDF')
    setNativeLocale('bogus')
    expect(nt('Choose a working directory')).toBe('Choose a working directory')
  })
  it('builds the Linux / Windows app menu in each language with Electron roles', () => {
    expect(labels(appMenuTemplate('en', 'linux', 'Open Ode Agent'))).toEqual(['File', 'Edit', 'View', 'Window'])
    const zh = appMenuTemplate('zh-CN', 'linux', 'Open Ode Agent')
    expect(labels(zh)).toEqual(['文件', '编辑', '视图', '窗口'])
    expect(labels(zh[1]!.submenu!).filter(Boolean)).toEqual(['撤销', '重做', '剪切', '复制', '粘贴', '删除', '全选'])
    expect(roles(zh)).toEqual(roles(appMenuTemplate('en', 'linux', 'x')))
    expect(roles(zh)).toContain('quit')
    expect(roles(zh)).not.toContain('pasteAndMatchStyle')
    // every non-separator item has a label (Electron's role labels are English only)
    const all = (m: NativeMenuItem[]): NativeMenuItem[] => m.flatMap((i) => [i, ...all(i.submenu ?? [])])
    expect(all(zh).filter((i) => i.type !== 'separator' && !i.label)).toEqual([])
  })
  it('adds the app menu on macOS', () => {
    const zh = appMenuTemplate('zh-CN', 'darwin', 'Open Ode Agent')
    expect(labels(zh)).toEqual(['Open Ode Agent', '文件', '编辑', '视图', '窗口'])
    expect(labels(zh[0]!.submenu!).filter(Boolean)).toEqual(['关于 Open Ode Agent', '服务', '隐藏 Open Ode Agent', '隐藏其他', '全部显示', '退出 Open Ode Agent'])
    expect(roles(zh)).toContain('pasteAndMatchStyle')
    expect(roles(zh)).toContain('front')
  })
})
