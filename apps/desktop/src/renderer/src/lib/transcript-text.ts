import { REPLAY_WARNING } from '@ode/core/always-offer'
import { getLocale, t } from '../i18n'
import { SANDBOX_MODE_INFO, sandboxText } from './sandbox'
import { sensitiveKind, sensitiveReason } from './sensitive'

/**
 * permission reasons come from the core engine in English. The fixed ones (and the
 * "rule … requires approval" / "denied by rule …" shapes) read in the UI language; anything else
 * (safety checks with their own detail) is shown as sent.
 */
export const FIXED_REASONS = [
  'file edits require approval',
  'reminders are set only after you approve',
  'reminders are changed only after you approve',
  'commands require approval',
  'commands require approval in acceptEdits mode',
  'plan mode is read-only',
  'controls your screen and keyboard',
  'read-only tool',
  'auto mode',
  'full access mode',
  'acceptEdits mode',
  // the rest of core's fixed reasons (routines, hooks, Windows safety checks)
  'routines are set only after you approve',
  'routines are changed only after you approve',
  'scheduled tasks are set only after you approve',
  'scheduled tasks are changed only after you approve',
  'provider connections are changed only after you approve',
  'approved by a PreToolUse hook',
  'a PreToolUse hook asks for approval',
  'blocked by a PreToolUse hook',
  'goal check blocked by a PreToolUse hook',
  'command could not be parsed safely',
  'runs a text as code (Invoke-Expression), which can’t be checked',
  'runs a hidden (encoded) PowerShell command',
] as const

/** what follows "dangerous command: " in core's built-in safety checks (bash and Windows) */
export const DANGER_WHY = [
  'uses sudo',
  'force push',
  'raw disk operation',
  'pipes a download into a shell',
  'runs as administrator',
  'shuts down or restarts the computer',
  'changes the PowerShell script policy',
  'switches user (su)',
  'fork bomb',
  'changes permissions of /',
  // the outbound gate (bots, assistant chats)
  'pushes code to a remote',
  'sends an e-mail',
  'changes something on GitHub',
  'sends data to a web service',
  'publishes a package or image',
  'runs commands on, or copies files to, another machine',
  'changes a cluster, cloud account or hosted service',
  'sends, posts, pays or deletes through an MCP tool',
] as const

function dangerWhy(why: string): string {
  if ((DANGER_WHY as readonly string[]).includes(why)) return t(why)
  let m = /^recursive force delete \((.+)\)$/.exec(why)
  if (m) return t('recursive force delete ({how})', { how: m[1]! })
  m = /^recursive delete \((.+)\)$/.exec(why)
  if (m) return t('recursive delete ({how})', { how: m[1]! })
  m = /^runs as administrator \((.+)\)$/.exec(why)
  if (m) return t('runs as administrator ({how})', { how: m[1]! })
  return why
}

export function permReason(reason: string): string {
  if (reason.startsWith(REPLAY_WARNING)) {
    const detail = reason.slice(REPLAY_WARNING.length).trim()
    return detail ? `${t(REPLAY_WARNING)} ${ordinaryReason(detail)}` : t(REPLAY_WARNING)
  }
  return ordinaryReason(reason)
}

function ordinaryReason(reason: string): string {
  if (getLocale() === 'zh-CN') {
    if (reason === 'Confirm one run of the front-end and back-end project code for this check.')
      return '请确认本次检查可运行项目的前端和后端脚本。'
    if (reason === 'Confirm one run of the detected project for this check.')
      return '请确认本次检查可运行已识别的项目。'
    if (reason === 'Confirm local HTML inspection in an isolated browser.') return '仅在隔离的浏览器中检查这份本地网页。'
    if (reason === 'Confirm this page in the isolated browser.') return '请核对要在隔离浏览器中查看的网页地址。'
    if (reason === 'Confirm the next linked page in the isolated browser.') return '请核对要继续打开的同站链接。'
    if (reason === 'Confirm PNG export with Inkscape.') return '请核对图表内容和保存位置。'
    if (reason === 'Confirm PowerPoint export with LibreOffice.') return '请确认允许本机 LibreOffice 验证并导出 PowerPoint 演示文稿。'
    if (reason === 'Confirm PDF export with LibreOffice.') return '请确认允许本机的 LibreOffice 在当前项目中创建 PDF。'
    if (reason === 'Confirm PDF conversion with LibreOffice.') return '请确认允许本机的 LibreOffice 读取本轮生成的文档并创建 PDF。'
    if (reason === 'Confirm the report and destination files for this export.') return '请确认报告内容和要导出的文件。'
    if (reason === 'Confirm this search query before sending it to a public search engine.') return '发送到公共搜索引擎前，请核对搜索词。'
    if (reason === 'Confirm access to this public URL for this task.') return '请确认本次任务可以访问此公开网址。'
  }
  if ((FIXED_REASONS as readonly string[]).includes(reason)) return t(reason)
  let m = /^rule (.+) requires approval$/.exec(reason)
  if (m) return t('rule {rule} requires approval', { rule: m[1]! })
  m = /^denied by rule (.+)$/.exec(reason)
  if (m) return t('denied by rule {rule}', { rule: m[1]! })
  m = /^allowed by rule (.+)$/.exec(reason)
  if (m) return t('allowed by rule {rule}', { rule: m[1]! })
  m = /^reads a web page on (.+)$/.exec(reason)
  if (m) return t('reads a web page on {site}', { site: m[1]! })
  m = /^runs outside the sandbox: ([\s\S]*)$/.exec(reason)
  if (m) return t('runs outside the sandbox: {why}', { why: m[1] === 'no reason given' ? t('no reason given') : m[1]! })
  // built-in safety checks
  m = /^dangerous command: (.+)$/.exec(reason)
  if (m) return t('dangerous command: {why}', { why: dangerWhy(m[1]!) })
  m = /^writes outside the workspace \((.+)\)$/.exec(reason)
  if (m) return t('writes outside the workspace ({path})', { path: m[1]! })
  m = /^reads outside the assistant's folder \((.+)\)$/.exec(reason)
  if (m) return t("reads outside the assistant's folder ({path})", { path: m[1]! })
  m = /^accesses a possible secret file \((.+)\)$/.exec(reason)
  if (m) return t('accesses a possible secret file ({file})', { file: m[1]! })
  m = /^reads a possible secret file \((.+)\)$/.exec(reason)
  if (m) return t('reads a possible secret file ({file})', { file: m[1]! })
  m = /^sensitive browser action \(([^)]+)\): ([\s\S]+)$/.exec(reason)
  if (m) return t('sensitive browser action ({kind}): {what}', { kind: sensitiveKind(m[1]!), what: sensitiveReason({ category: m[1]!, reason: m[2]! }) })
  m = /^the (\S+) sandbox you picked can't start here \((.+)\), so commands run without it and need your approval$/.exec(reason)
  if (m) {
    const info = SANDBOX_MODE_INFO[m[1] as keyof typeof SANDBOX_MODE_INFO]
    return t('the {mode} sandbox you picked can’t start here ({why}), so commands run without it and need your approval', { mode: info ? info.label.toLowerCase() : m[1]!, why: sandboxText(m[2]!) })
  }
  // no OS sandbox on this system (Windows): Auto asks for each command too
  m = /^(.+), so each command needs your approval$/.exec(reason)
  if (m) return t('{why}, so each command needs your approval', { why: sandboxText(m[1]!) })
  return reason
}

/** reasons from core's built-in safety checks (asked every time) — one copy, in core (pure module) */
export { isSafetyReason } from '@ode/core/always-offer'
