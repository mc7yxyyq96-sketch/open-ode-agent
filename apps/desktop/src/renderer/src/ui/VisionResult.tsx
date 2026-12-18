import type { VisualReview, VisualReport } from '@ode/core'
import { Eye } from 'lucide-react'
import { maskText } from '../lib/mask'
import './vision-result.css'

const unavailable = new Map([
  ['Choose a vision-capable model or a vision relay.', '请选择能看图的模型或设置视觉中转。'],
  ['The two screenshots could not be verified.', '两张截图未通过校验。'],
  ['The vision model did not complete the review.', '视觉模型未完成检查。'],
  ['The vision model returned an invalid verdict.', '视觉模型未返回有效的检查结果。'],
  ['The vision review timed out.', '模型看图超时。'],
  ['The vision review could not be completed.', '本次模型看图未完成。'],
])

export function visionDetail(detail: string, zh: boolean) {
  return maskText((zh && unavailable.get(detail)) || detail)
}

export function inspectionLabel(report: VisualReport, retest: boolean | undefined, zh: boolean) {
  const r = report.review
  const status = r?.verdict === 'unavailable' ? zh ? '模型未完成' : 'Review incomplete'
    : r?.verdict === 'revise' ? zh ? '画面需调整' : 'Visual changes needed'
    : !report.passed ? zh ? '视觉未通过' : 'Visual issues'
    : retest ? zh ? '复测通过' : 'Retest passed'
    : r ? zh ? '看图通过' : 'Image review passed'
    : zh ? '视觉通过' : 'Visual pass'
  return report.attempts && report.attempts > 1
    ? (zh ? '第 ' + report.attempts + ' 轮' : 'Round ' + report.attempts) + ' · ' + status
    : status
}

/** The vision opinion is one part of the overall result. Specific issues
 * appear next to the affected viewport, alongside layout findings. */
export function VisionResult({ result, zh }: { result: VisualReview; zh: boolean }) {
  const verdict = result.verdict === 'pass' ? zh ? '看图通过' : 'Image review passed'
    : result.verdict === 'revise' ? zh ? '需调整画面' : 'Revision requested'
    : zh ? '看图未完成' : 'Image review incomplete'
  const model = maskText(result.model)
  return <div className="vs-opinion" data-testid="visual-review" data-verdict={result.verdict}>
    <div><Eye size={14} aria-hidden /><strong>{verdict}</strong>
      {model && <bdi title={model}>{model}</bdi>}</div>
    <p>{visionDetail(result.summary, zh)}</p>
  </div>
}
