import type { AgentClient } from '@ode/client'
import type { LiveSource, LiveStack } from '@ode/core'
import { useState } from 'react'
import { sourceKey } from '../lib/live-canvas'
import { maskText } from '../lib/mask'
import { cleanStack, validateStack } from '../lib/visual-stack'
import { StackFields } from './StackFields'

export type Launch = { stack: LiveStack; approvedDigest: string }

export function LiveStackPanel({ client, sid, entry, source, zh, onStart, cancel }: {
  client: AgentClient; sid: string; entry: string; source?: LiveSource; zh: boolean
  onStart(data: Launch): void; cancel(): void
}) {
  const [stack, set] = useState<LiveStack>({ frontend: 'web.mjs', backend: 'api.mjs' })
  const [pending, wait] = useState(false)
  const [message, report] = useState('')
  const [plan, show] = useState<{ digest: string; files: string[]; revision?: string }>()
  const prepare = async () => {
    const clean = cleanStack(stack)
    const error = validateStack(clean, zh)
    if (error) return report(error)
    wait(true)
    report('')
    try {
      const response = await client.livePreview(sid, { kind: 'prepare', entry, stack: clean, ...(source && { source }) })
      if (response.kind !== 'prepared' || sourceKey(response.source) !== sourceKey(source) || !/^[a-f0-9]{64}$/.test(response.digest))
        throw new Error()
      set(clean)
      show(response)
    } catch {
      report(zh ? '未能读取这个版本的服务文件，请检查路径和权限。' : 'Cannot read these files in this version. Check paths and permissions.')
    } finally { wait(false) }
  }
  return <section className="lv-launch" data-testid="live-stack-panel">
    <strong>{zh ? '在当前版本启动前后端' : 'Start services for this version'}</strong>
    {plan ? <>
      <div className="lv-launch-cmd"><code>node {maskText(stack.backend)}</code><code>node {maskText(stack.frontend)}</code></div>
      <details><summary>{zh ? '查看文件' : 'Review files'} · {plan.files.length} · {plan.digest.slice(0, 10)}</summary>
        <code>{maskText(plan.files.join('\n'))}</code></details>
      <p>{zh ? '将在临时目录运行这份代码。仅启动信任的项目。切换折页时服务继续运行，退出预览后停止。'
        : 'Runs this snapshot in a temporary folder. Only start trusted code. Switching folds keeps it running until you close the preview.'}</p>
    </> : <StackFields prefix="live" stack={stack} zh={zh} disabled={pending}
      update={value => { set(value); report('') }} />}
    {message && <p role="alert" className="lv-danger">{message}</p>}
    <div className="lv-row">
      <button type="button" onClick={() => plan ? show(undefined) : cancel()}>{plan ? zh ? '修改入口' : 'Edit entries' : zh ? '取消' : 'Cancel'}</button>
      <button type="button" className="lv-primary" data-testid={plan ? 'live-approve-stack' : 'live-prepare-stack'}
        disabled={pending} onClick={() => plan ? onStart({ stack, approvedDigest: plan.digest }) : void prepare()}>
        {plan ? zh ? '允许本次启动' : 'Allow this launch' : pending ? zh ? '正在核对…' : 'Checking…' : zh ? '核对文件' : 'Check files'}
      </button>
    </div>
  </section>
}
