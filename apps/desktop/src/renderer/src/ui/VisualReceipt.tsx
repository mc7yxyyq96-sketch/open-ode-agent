import type { SplitTaskState, VisualSpec } from '@ode/core'
import type { SplitCheck } from '@ode/server'
import { CircleCheck, CircleAlert, Eye, Monitor, MonitorPlay, ScanLine, Server, Smartphone } from 'lucide-react'
import { useContext } from 'react'
import { useLocale } from '../i18n/react'
import { maskText } from '../lib/mask'
import { candidateReport, displayReport, PreviewFold } from '../lib/visual-folds'
import { issueLabels, visualDetail } from './LiveLeaves'
import { FrameworkInfo } from './StackFields'
import { inspectionLabel, VisionResult } from './VisionResult'
import './visual-receipt.css'

export function PreviewTask({ team, task, compact }: { team: string; task: SplitTaskState; compact?: boolean }) {
  const nav = useContext(PreviewFold)
  const zh = useLocale().locale === 'zh-CN'
  const report = displayReport(task.visual)
  if (!nav || !task.branch || task.status === 'queued') return null
  return <div className="vc-task">
    <button className="vc-link" type="button" data-testid="preview-fold" onClick={() =>
      nav.open({ team, source: { toolCallId: team, taskId: task.id } })}>
      <MonitorPlay size={14} aria-hidden />{zh ? '独立预览' : 'Open preview'}
    </button>
    {!compact && report && <span data-pass={report.passed} data-testid="task-visual">
      {report.passed ? <CircleCheck size={13}/> : <CircleAlert size={13}/>}
      {report.review || (report.attempts ?? 0) > 1 ? inspectionLabel(report, task.visualRetest, zh)
        : report.passed ? task.visualRetest ? zh ? '复测通过' : 'Retest passed'
        : zh ? '双端布局通过' : 'Both layouts passed' : zh ? '布局未通过' : 'Check layout'}
    </span>}
  </div>
}

export function VisualReceipt({ check, plan }: { check?: SplitCheck; plan?: VisualSpec }) {
  const zh = useLocale().locale === 'zh-CN'
  const nav = useContext(PreviewFold)
  const spec = check?.visual ?? plan
  if (!spec) return null
  const stamp = check?.candidate
  const result = candidateReport(check)
  const state = check?.visualRunning ? 'running' : result ? result.passed ? 'pass' : 'fail'
    : check && !check.active ? 'incomplete' : 'waiting'
  const message = {
    running: zh ? '正在运行页面' : 'Checking preview',
    waiting: zh ? '视觉验收' : 'Visual checks',
    incomplete: zh ? '未完成视觉验收' : 'Visual check incomplete',
    pass: zh ? '双端视觉通过' : 'Both previews passed',
    fail: zh ? '视觉未通过' : 'Visual check failed',
  }[state]
  const n = spec.clicks?.length ?? 0
  const path = [...(spec.clicks ?? []), ...(spec.expect ? [spec.expect.selector + ' = ' + spec.expect.text] : [])]
  return <div className="vc-receipt" data-testid="visual-receipt" data-result={state}>
    <header>
      <ScanLine size={15} aria-hidden /><strong>{message}</strong>
      <bdi title={maskText(spec.entry)}>{maskText(spec.entry)}</bdi>
      {nav && stamp && check && !['stale','stopped'].includes(check.status) && <button type="button"
        data-testid="preview-candidate" className="vc-link" onClick={() => nav.open({ team: check.toolCallId, source: { checkId: check.id } })}>
        <MonitorPlay size={14} />{zh ? '预览候选版本' : 'Open candidate'}
      </button>}
    </header>
    {!result && <div className="vc-description">
      {zh ? '项目测试通过后，在隔离浏览器中运行桌面和手机页面。' :
        'After tests pass, run the page in an isolated browser at desktop and phone sizes.'}
    </div>}
    {(!result || check?.status === 'awaiting_test') && (spec.stack || spec.vision) && <div className="vc-scope" data-testid="visual-scope">
      {spec.stack && <div>
        <Server size={13} aria-hidden />
        {spec.stack.framework ? <FrameworkInfo stack={spec.stack} zh={zh} /> : <div>{zh ? '运行 Node 后端和前端' : 'Run Node backend and frontend'}
          <div><code>{maskText(spec.stack.backend)}</code> · <code>{maskText(spec.stack.frontend)}</code></div>
          {!!spec.stack.files?.length && <details>
            <summary>{zh ? '附带文件' : 'Additional files'} · {spec.stack.files.length}</summary>
            {spec.stack.files.map((f, i) => <div key={i}><code>{maskText(f)}</code></div>)}
          </details>}
        </div>}
      </div>}
      {spec.vision && <div>
        <Eye size={13} aria-hidden />
        <div>{zh ? '将双端截图发给 ' : 'Send both screenshots to '}
          <bdi>{check?.visualModel ? maskText(check.visualModel) : zh ? '视觉模型' : 'the vision model'}</bdi>
          <div>{maskText(spec.vision.goal)}</div>
        </div>
      </div>}
      {check?.status === 'awaiting_test' && <strong>{zh ? '允许一次将同时批准以上操作。' : 'Allow once also approves these actions for this run.'}</strong>}
    </div>}
    {!!path.length && <div className="vc-path" data-testid="visual-steps">
      {path.map((part, i) => <span key={i}>{i > 0 && ' → '}<code>{maskText(part)}</code></span>)}
    </div>}
    {result && result.screens.map(s => {
      const Icon = s.width > 500 ? Monitor : Smartphone
      const valid = !!s.hash && s.steps === n && !s.issues.length
      return <div key={s.width}>
        <div className="vc-screen" data-pass={valid}><Icon size={13} />
          <span>{s.width} × {s.height}</span>
          {!!n && <span>{s.steps}/{n} {zh ? '步' : 'clicks'}</span>}
          {s.hash && <code title={'SHA-256 · ' + s.hash}>{s.hash.slice(0,8)}</code>}
          {valid ? <CircleCheck size={13} /> : <CircleAlert size={13} />}
        </div>
        {s.issues.map((i,k) => <div key={k} className="vc-defect" title={visualDetail(i, zh)}>
          {issueLabels[i.code]?.[zh ? 0 : 1] ?? i.code}
          {i.selector && <code>{maskText(i.selector)}</code>}
          <span>{visualDetail(i, zh)}</span>
        </div>)}
      </div>
    })}
    {result?.review && <VisionResult result={result.review} zh={zh} />}
  </div>
}
