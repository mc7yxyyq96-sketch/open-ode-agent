import { createContext } from 'react'
import { CircleCheck, CircleDot } from 'lucide-react'
import { REDACTED, SECRET_ENV_NAME } from '@ode/core/redact'
import { getLocale, t as tr } from '../i18n'
import { localDuration } from '../lib/duration'
import type { ToolItem } from '../lib/group'
import { duration } from '../lib/jobs'
import { maskCommand, maskOutput, maskText } from '../lib/mask'

/** Only the main transcript has an adjoining work canvas. */
export const CanvasBesideChat = createContext(false)

/** Never add the full, untrusted MCP object to a tooltip, title or clipboard. */
function foldInput(input: unknown): string {
  const json = JSON.stringify(input, (key, value) => {
    const name = key.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[.\s-]/g, '_')
    if (SECRET_ENV_NAME.test(name) || /cookie|authorization|bearer|session|password|passphrase|secret|token|signature|headers/i.test(key)) return REDACTED
    return typeof value === 'string' ? maskCommand(value) : value
  }, 2)
  return maskOutput(json ?? '')
}

/** Preserve a human-written preview verbatim apart from masking secrets. */
export function foldPreview(t: ToolItem): string {
  if (t.preview == null) return foldInput(t.input)
  // Only translate host-generated labels. Keep both command lines, included
  // filenames, the screenshot recipient and the full checked digest visible.
  if (t.name === 'VisualCheck') {
    const zh = getLocale() === 'zh-CN'
    const send = '发送桌面和手机截图给视觉模型 / Send both screenshots to '
    return maskOutput(t.preview.split('\n').map(line => {
      if (line === '在临时副本执行项目代码 / Run project code in a temporary copy')
        return zh ? '在临时副本中运行项目' : 'Run project code in a temporary copy'
      if (line === '仅限可信项目，执行配置及已安装依赖 / Runs trusted config and installed dependencies')
        return zh ? '会执行项目配置和已装依赖。请仅运行可信项目。' : 'Runs project configuration and installed dependencies. Only run trusted projects.'
      if (line === 'Offline visual check' && zh) return '离线视觉检查'
      if (line.startsWith(send)) {
        const id = line.slice(send.length)
        if (!zh) return 'Send both screenshots to ' + id
        return '发送桌面和手机截图给 ' + (id === 'the configured vision model.' ? '当前视觉模型' : id)
      }
      return zh ? line.replace(/^(.+\.(?:html?|py|json) · )(\d+) clicks$/i, '$1$2 次点击').replace(/^(\d+) files$/, '$1 个文件') : line
    }).join('\n'))
  }
  if (/^\s*(?:\{|\[)/.test(t.preview)) {
    try {
      return foldInput(JSON.parse(t.preview))
    } catch {
      // Some servers send a partial object followed by explanatory text.
    }
  }
  return maskOutput(t.preview)
}

export function FoldToolMark({ t }: { t: ToolItem }) {
  // A historical call without its result isn't proof of success.
  const done = t.status === 'done' && !t.isError && t.output !== undefined
  const ms = t.durationMs
  const elapsed = ms != null && ms > 0 && (t.status === 'done' || t.status === 'error')
    ? ms < 1000 ? localDuration(`${ms}ms`) : ms < 60_000 ? localDuration(`${Number((ms / 1000).toFixed(1))}s`) : duration(ms)
    : undefined
  if (t.status === 'awaiting') return <span className="fold-tool-wait"><CircleDot size={12} aria-hidden />{tr('Needs approval')}</span>
  if (!done && !elapsed) return null
  return (
    <span className="fold-tool-mark">
      {done && <CircleCheck size={14} role="img" aria-label={tr('Call completed')} />}
      {elapsed && <span className="fold-tool-time" title={tr('Tool call duration')}>{elapsed}</span>}
    </span>
  )
}

/** Keep exact call IDs selectable, but out of the main reading flow. */
export function FoldToolTrace({ t, mcp }: { t: ToolItem; mcp?: boolean }) {
  const args = mcp ? foldInput(t.input) : ''
  return (
    <div className="fold-tool-trace">
      <div className="fold-tool-ref">
        <code>{maskText(t.name)}</code>
        <span>{tr('Call ID')}</span>
        <code dir="ltr">{maskText(t.id)}</code>
      </div>
      {args && args !== '{}' && (
        <details className="fold-tool-input">
          <summary>{tr('Show arguments')}</summary>
          <pre>{args}</pre>
        </details>
      )}
    </div>
  )
}
