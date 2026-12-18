import type { AgentClient } from '@ode/client'
import type { LiveSource, LiveStack } from '@ode/core'
import { useEffect, useState } from 'react'
import { sourceKey } from '../lib/live-canvas'
import { maskText } from '../lib/mask'
import { cleanStack, validateStack } from '../lib/visual-stack'
import { FrameworkInfo, StackFields } from './StackFields'

export type Launch = { stack: LiveStack; approvedDigest: string }

export function LiveStackPanel({ client, sid, entry, source, zh, onStart, cancel, detected }: {
  client: AgentClient; sid: string; entry: string; source?: LiveSource; zh: boolean
  detected?: LiveStack
  onStart(data: Launch): void; cancel(): void
}) {
  const [stack, set] = useState<LiveStack>(detected ?? { frontend: 'web.mjs', backend: 'api.mjs' })
  const [pending, wait] = useState(!!detected)
  const [message, report] = useState('')
  const [plan, show] = useState<{ digest: string; files: string[]; revision?: string }>()
  const prepare = async (signal?: AbortSignal) => {
    const clean = cleanStack(stack)
    const error = validateStack(clean, zh)
    if (error) return report(error)
    wait(true)
    report('')
    try {
      const response = await client.livePreview(sid, { kind: 'prepare', entry, stack: clean, ...(source && { source }) }, signal)
      if (signal?.aborted) return
      if (response.kind !== 'prepared' || sourceKey(response.source) !== sourceKey(source) || !/^[a-f0-9]{64}$/.test(response.digest))
        throw new Error()
      set(clean)
      show(response)
    } catch {
      if (!signal?.aborted) report(zh ? '未能读取这个版本的服务文件，请检查路径和权限。' : 'Cannot read these files in this version. Check paths and permissions.')
    } finally { if (!signal?.aborted) wait(false) }
  }
  // The parent keys this panel to a single source and project. Preparing a
  // manifest is read-only; only the explicit approval button can start it.
  useEffect(() => {
    if (!detected) return
    const ctl = new AbortController()
    void prepare(ctl.signal)
    return () => ctl.abort()
  }, [])
  return <section className="lv-launch" data-testid="live-stack-panel">
    {detected ? <FrameworkInfo stack={detected} zh={zh} />
      : <strong>{zh ? '在当前版本启动前后端' : 'Start services for this version'}</strong>}
    {plan ? <>
      {!detected && <div className="lv-launch-cmd"><code>node {maskText(stack.backend)}</code><code>node {maskText(stack.frontend)}</code></div>}
      <details><summary>{zh ? '查看文件' : 'Review files'} · {plan.files.length} · {plan.digest.slice(0, 10)}</summary>
        <code>{maskText(plan.files.join('\n'))}</code></details>
      <p>{detected ? zh ? '仅启动这个版本。切换折页会保留服务，退出预览后停止。'
        : 'Runs only this version. Switching Folds keeps it running until you close the preview.'
        : zh ? '将在临时目录运行这份代码。仅启动信任的项目。切换折页时服务继续运行，退出预览后停止。'
        : 'Runs this snapshot in a temporary folder. Only start trusted code. Switching folds keeps it running until you close the preview.'}</p>
    </> : !detected && <StackFields prefix="live" stack={stack} zh={zh} disabled={pending}
      update={value => { set(value); report('') }} />}
    {message && <p role="alert" className="lv-danger">{message}</p>}
    <div className="lv-row">
      <button type="button" data-testid="live-cancel-stack" onClick={() => plan && !detected ? show(undefined) : cancel()}>
        {detected ? zh ? '更换入口' : 'Change entry' : plan ? zh ? '修改入口' : 'Edit entries' : zh ? '取消' : 'Cancel'}</button>
      <button type="button" className="lv-primary" data-testid={plan ? 'live-approve-stack' : 'live-prepare-stack'}
        disabled={pending} onClick={() => plan ? onStart({ stack, approvedDigest: plan.digest }) : void prepare()}>
        {plan ? zh ? '允许本次启动' : 'Allow this launch' : pending ? zh ? '正在核对…' : 'Checking…' : zh ? '核对文件' : 'Check files'}
      </button>
    </div>
  </section>
}
