/**
 * BL-107b slice 5: text the main process shows itself (the app menu, native file dialogs, the custom
 * editor confirmation). The renderer owns the language choice (system or a saved pick) and tells main
 * over `app:locale`; until it does, main follows the OS language. Pure (no Electron import) so the
 * menu template and the strings are unit-tested; English is the key, like the renderer catalogue.
 */
export type NativeLocale = 'en' | 'zh-CN'

const ZH: Record<string, string> = {
  File: '文件',
  Edit: '编辑',
  View: '视图',
  Window: '窗口',
  'About {app}': '关于 {app}',
  Services: '服务',
  'Hide {app}': '隐藏 {app}',
  'Hide Others': '隐藏其他',
  'Show All': '全部显示',
  'Quit {app}': '退出 {app}',
  Quit: '退出',
  Close: '关闭',
  'Close Window': '关闭窗口',
  Undo: '撤销',
  Redo: '重做',
  Cut: '剪切',
  Copy: '复制',
  Paste: '粘贴',
  'Paste and Match Style': '粘贴并匹配样式',
  Delete: '删除',
  'Select All': '全选',
  Reload: '重新加载',
  'Force Reload': '强制重新加载',
  'Toggle Developer Tools': '切换开发者工具',
  'Actual Size': '实际大小',
  'Zoom In': '放大',
  'Zoom Out': '缩小',
  'Toggle Full Screen': '切换全屏',
  Minimize: '最小化',
  Zoom: '缩放',
  'Bring All to Front': '全部置于顶层',
  'Choose a working directory': '选择工作目录',
  'Export session': '导出会话',
  'Save crash reports': '保存崩溃报告',
  'Save crash dump': '保存崩溃转储',
  'Save page as PDF': '将网页存储为 PDF',
  'Use this command': '使用此命令',
  Cancel: '取消',
  'Open files with a custom command': '用自定义命令打开文件',
  'Open files from the code peek with this command?': '用这个命令打开代码速览中的文件？',
  '{file}, {line} and {col} are filled in. The program runs directly (no shell).': '会自动填入 {file}、{line} 和 {col}。程序会被直接运行（不经过 shell）。',
}
export const NATIVE_ZH: Readonly<Record<string, string>> = ZH

/** Any Chinese tag → zh-CN, anything else → English. */
export function nativeLocale(tag: unknown): NativeLocale {
  return typeof tag === 'string' && /^zh([-_]|$)/i.test(tag) ? 'zh-CN' : 'en'
}

/** Translate `en` and fill `{name}` placeholders; placeholders without a value stay as written. */
export function nativeText(locale: NativeLocale, en: string, vars: Record<string, string> = {}): string {
  const s = locale === 'zh-CN' ? (ZH[en] ?? en) : en
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k]! : m))
}

let current: NativeLocale = 'en'
/** Main process: the language for native text from now on (from the renderer's `app:locale`). */
export function setNativeLocale(tag: unknown): NativeLocale {
  current = nativeLocale(tag)
  return current
}
export const getNativeLocale = () => current
/** Native text in the current language. */
export const nt = (en: string, vars?: Record<string, string>) => nativeText(current, en, vars)

/** The bits of Electron's MenuItemConstructorOptions the template uses. */
export interface NativeMenuItem {
  label?: string
  role?: string
  enabled?: boolean
  type?: 'separator'
  submenu?: NativeMenuItem[]
}

/**
 * The application menu: Electron's default menu, but with labels in the UI language (Electron's own
 * role labels are English only). Roles keep their accelerators and behaviour; while App Lock is active,
 * reload and developer tools roles are disabled so the lock screen cannot be inspected or bypassed.
 */
export function appMenuTemplate(locale: NativeLocale, platform: string, app: string, opts?: { locked?: boolean }): NativeMenuItem[] {
  const L = (en: string, vars?: Record<string, string>) => nativeText(locale, en, vars)
  const sep: NativeMenuItem = { type: 'separator' }
  const mac = platform === 'darwin'
  const unlocked = !opts?.locked
  const item = (role: string, en: string, vars?: Record<string, string>, enabled?: boolean): NativeMenuItem => ({
    role,
    label: L(en, vars),
    ...(enabled === undefined ? {} : { enabled }),
  })
  const menus: NativeMenuItem[] = []
  if (mac)
    menus.push({
      label: app,
      submenu: [item('about', 'About {app}', { app }), sep, { role: 'services', label: L('Services') }, sep, item('hide', 'Hide {app}', { app }), item('hideOthers', 'Hide Others'), item('unhide', 'Show All'), sep, item('quit', 'Quit {app}', { app })],
    })
  menus.push({ label: L('File'), submenu: [mac ? item('close', 'Close Window') : item('quit', 'Quit')] })
  menus.push({
    label: L('Edit'),
    submenu: [
      item('undo', 'Undo'),
      item('redo', 'Redo'),
      sep,
      item('cut', 'Cut'),
      item('copy', 'Copy'),
      item('paste', 'Paste'),
      ...(mac ? [item('pasteAndMatchStyle', 'Paste and Match Style')] : []),
      item('delete', 'Delete'),
      sep,
      item('selectAll', 'Select All'),
    ],
  })
  menus.push({
    label: L('View'),
    submenu: [
      item('reload', 'Reload', undefined, unlocked ? undefined : false),
      item('forceReload', 'Force Reload', undefined, unlocked ? undefined : false),
      item('toggleDevTools', 'Toggle Developer Tools', undefined, unlocked ? undefined : false),
      sep,
      item('resetZoom', 'Actual Size'),
      item('zoomIn', 'Zoom In'),
      item('zoomOut', 'Zoom Out'),
      sep,
      item('togglefullscreen', 'Toggle Full Screen'),
    ],
  })
  menus.push({
    label: L('Window'),
    submenu: mac ? [item('minimize', 'Minimize'), item('zoom', 'Zoom'), sep, item('front', 'Bring All to Front')] : [item('minimize', 'Minimize'), item('zoom', 'Zoom'), item('close', 'Close')],
  })
  return menus
}
