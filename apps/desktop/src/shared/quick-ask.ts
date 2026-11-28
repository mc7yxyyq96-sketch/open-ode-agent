/**
 * quick launcher / floating mini window helpers (pure; no Electron).
 * Clean-room — no Yan Agent code.
 */
import { nativeText, type NativeLocale } from './native-text'

/** Global hotkey: ask from any app. */
export const QUICK_ASK_ACCELERATOR = 'CommandOrControl+Shift+Space'

export type QuickAskDrop = {
  path: string
  kind: 'file' | 'folder' | 'image'
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic', '.tif', '.tiff'])

const ZH: Record<string, string> = {
  'Ask Open Ode Agent…': '问 Open Ode Agent…',
  'New assistant chat': '新建助手对话',
  'Keyboard shortcuts': '键盘快捷键',
  'Ask from anywhere': '随处提问',
  'Ask Open Ode Agent': '问 Open Ode Agent',
  'Type a question…': '输入问题…',
  Send: '发送',
  'Open in Open Ode Agent': '在 Open Ode Agent 中打开',
  'Drop files or folders here': '拖入文件或文件夹',
  'Waiting for an answer…': '正在回答…',
  'Needs approval in the app': '需要在应用中批准',
  'Press {key} from any app': '任意应用中按 {key}',
  '{n} attachment': '{n} 个附件',
  '{n} attachments': '{n} 个附件',
  'Attached paths:': '附带路径：',
  'Quick ask': '快速提问',
  Close: '关闭',
  Stop: '停止',
  'Server is starting…': '服务正在启动…',
  'Could not start a chat': '无法开始对话',
  'No reply yet — try again.': '还没有回复 — 再试一次。',
  'The earlier quick-ask chat was removed, so this one opened a new chat.': '之前的快速提问对话已被删除，这个问题开了新对话。',
  'The last question was still running (maybe waiting for your approval), so this one opened a new chat.': '上一个问题还没结束（可能在等你批准），这个问题开了新对话。',
}

function bt(locale: NativeLocale, en: string, vars: Record<string, string> = {}) {
  const s = locale === 'zh-CN' ? (ZH[en] ?? nativeText(locale, en)) : en
  return s.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
}

export const quickAskText = bt

/** Human label for the accelerator (⌘/Ctrl). */
export function quickAskHotkeyLabel(accelerator = QUICK_ASK_ACCELERATOR, platform = process.platform): string {
  const mac = platform === 'darwin'
  return accelerator
    .replace(/CommandOrControl/g, mac ? '⌘' : 'Ctrl')
    .replace(/\+/g, '+')
    .replace(/Shift/g, mac ? '⇧' : 'Shift')
    .replace(/Space/g, mac ? 'Space' : 'Space')
}

export function extOf(p: string): string {
  const base = p.replace(/\\/g, '/').split('/').pop() ?? p
  const i = base.lastIndexOf('.')
  return i <= 0 ? '' : base.slice(i).toLowerCase()
}

/** Classify a dropped / argv path (existence checked by the caller when needed). */
export function classifyDropPath(p: string, isDirectory?: boolean): QuickAskDrop | null {
  const path = typeof p === 'string' ? p.trim() : ''
  if (!path || path.length > 4096) return null
  if (path.includes('\0') || /\n|\r/.test(path)) return null
  if (isDirectory === true) return { path, kind: 'folder' }
  if (IMAGE_EXT.has(extOf(path))) return { path, kind: 'image' }
  return { path, kind: 'file' }
}

/** Absolute file/folder paths from a second-instance argv (skips flags, the executable, and electron). */
export function parseArgvPaths(
  argv: string[],
  isAbs: (p: string) => boolean = (p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p),
): string[] {
  const out: string[] = []
  let skippedExe = false
  for (const a of argv) {
    if (!a || a === '-' || a.startsWith('-')) continue
    if (a.includes('://')) continue
    if (!isAbs(a)) continue
    // first absolute path is the running binary / app entry — never treat it as a drop
    if (!skippedExe) {
      skippedExe = true
      continue
    }
    if (/[/\\]electron(?:\.exe)?$/i.test(a) || /\.asar$/i.test(a) || /\.(?:mjs|cjs|js)$/i.test(a)) continue
    if (!out.includes(a)) out.push(a)
    if (out.length >= 20) break
  }
  return out
}

/** Prompt suffix listing dropped paths (folders / files / images). */
export function attachedPathsNote(drops: QuickAskDrop[], locale: NativeLocale = 'en'): string {
  if (!drops.length) return ''
  const head = bt(locale, 'Attached paths:')
  return '\n\n' + head + '\n' + drops.map((d) => `- ${d.path}${d.kind === 'folder' ? '/' : ''}`).join('\n')
}

export function attachmentsLabel(n: number, locale: NativeLocale): string {
  if (n <= 0) return ''
  return n === 1 ? bt(locale, '{n} attachment', { n: '1' }) : bt(locale, '{n} attachments', { n: String(n) })
}

export type QuickTrayId = 'ask' | 'new-chat' | 'shortcuts'

export interface QuickTrayItem {
  id: QuickTrayId
  label: string
  enabled: boolean
}

/** Extra tray actions for (inserted after Open). */
export function quickTrayItems(locale: NativeLocale): QuickTrayItem[] {
  return [
    { id: 'ask', label: bt(locale, 'Ask Open Ode Agent…'), enabled: true },
    { id: 'new-chat', label: bt(locale, 'New assistant chat'), enabled: true },
    { id: 'shortcuts', label: bt(locale, 'Keyboard shortcuts'), enabled: true },
  ]
}

/** Copy + hotkey line shown in the mini window chrome. */
export function quickAskChrome(locale: NativeLocale, registered: boolean, platform = process.platform) {
  const key = quickAskHotkeyLabel(QUICK_ASK_ACCELERATOR, platform)
  return {
    title: bt(locale, 'Quick ask'),
    placeholder: bt(locale, 'Type a question…'),
    send: bt(locale, 'Send'),
    open: bt(locale, 'Open in Open Ode Agent'),
    drop: bt(locale, 'Drop files or folders here'),
    waiting: bt(locale, 'Waiting for an answer…'),
    approval: bt(locale, 'Needs approval in the app'),
    hint: bt(locale, 'Press {key} from any app', { key }),
    close: bt(locale, 'Close'),
    stop: bt(locale, 'Stop'),
    starting: bt(locale, 'Server is starting…'),
    failed: bt(locale, 'Could not start a chat'),
    empty: bt(locale, 'No reply yet — try again.'),
    chatGone: bt(locale, 'The earlier quick-ask chat was removed, so this one opened a new chat.'),
    chatBusy: bt(locale, 'The last question was still running (maybe waiting for your approval), so this one opened a new chat.'),
    hotkey: key,
  }
}
