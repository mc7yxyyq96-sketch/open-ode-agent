import { isVisualSelector } from '@ode/core/visual-selector'
import type { LiveStack, LiveView, VisualSpec } from '@ode/core'
import type { LiveMark } from './live-mark'
import { maskOutput } from './mask'
import { cleanStack, frameworkChoice, sameStack, validateStack } from './visual-stack'

export type VisualDraft = {
  enabled: boolean
  clicks: string
  selector: string
  expected: string
  /** A model switch invalidates the current screenshot opt-in. */
  reviewModel?: string
  goal?: string
  launch?: boolean
  stack?: LiveStack
  repairLimit?: number
}

export function visualDraft(spec?: VisualSpec, stack?: LiveStack): VisualDraft {
  // A recording can fill in controls but cannot authorize new processes,
  // screenshot sharing, or repairs. Only a manually run view provides paths.
  return {
    enabled: true, clicks: spec?.clicks?.join('\n') ?? '',
    selector: spec?.expect?.selector ?? '', expected: spec?.expect?.text ?? '',
    ...(stack && !validateStack(stack, false) ? { stack: cleanStack(stack) } : {}),
  }
}

// Controls act on the top-level project only. Do not attach a branch's frame
// or browser credentials to the next task.
export function projectMark(view: LiveView, spec?: VisualSpec): LiveMark | undefined {
  const { entry, digest, width, height } = view
  if (view.source || !entry || entry !== maskOutput(entry) || !/^[a-f0-9]{64}$/.test(digest) || (spec && spec.entry !== entry)) return
  return { entry, digest, width, height, selector: '', tag: '', box: [], whole: true, visual: visualDraft(spec, view.stack),
    ...(view.stack && { stack: view.stack }) }
}

export function visualRequest(mark: LiveMark, zh: boolean): { spec?: VisualSpec; error?: string } {
  const draft = mark.visual
  if (!draft?.enabled) return {}
  if (mark.stack?.framework && !draft.launch)
    return { error: zh ? '请勾选本次项目启动，或关闭自动视觉验收。' : 'Enable project startup for this task or turn off visual checks.' }
  if ((mark.stack?.framework || draft.stack?.framework) &&
      (!sameStack(mark.stack, draft.stack) || !frameworkChoice({ entry: mark.entry, stack: draft.stack })))
    return { error: zh ? '项目入口已改变，请重新打开预览。' : 'Project entry changed. Reopen the preview.' }
  const clicks = draft.clicks.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  const selector = draft.selector.trim()
  const text = draft.expected.trim()
  if (!!selector !== !!text)
    return { error: zh ? '请同时填写结果控件和预期文字，或将两项都留空。' : 'Fill in both the result selector and expected text or leave both empty.' }
  if (clicks.length > 10 || text.length > 128 || [selector, ...clicks].some(s => s.length > 512))
    return { error: zh ? '最多 10 次点击，每个选择器最多 512 个字符，预期文字最多 128 个字符。' : 'Use up to 10 clicks, 512 characters per selector and 128 per expected label.' }
  if ((selector && !isVisualSelector(selector)) || !clicks.every(isVisualSelector))
    return { error: zh ? '请选择单个控件，例如 #book。每个点击单独一行。' : 'Use a single selector such as #book for each step, one per line.' }
  if ([text, selector, ...clicks].some(s => maskOutput(s) !== s || /[\p{Cc}\p{Cf}]/u.test(s)))
    return { error: zh ? '请移除敏感内容或不可见字符。' : 'Remove secrets and hidden characters from the check.' }
  const spec: VisualSpec = { entry: mark.entry, ...(clicks.length ? { clicks } : {}), ...(selector ? { expect: { selector, text } } : {}) }
  if (draft.reviewModel) {
    const goal = draft.goal?.trim().replace(/\r?\n/g, ' ')
    if (!goal || goal.length > 512 || maskOutput(goal) !== goal || /[\p{Cc}\p{Cf}]/u.test(goal))
      return { error: zh ? '请用 512 个字符以内的文字说明要核对的画面，避免敏感内容。'
        : 'Describe the visual goal in up to 512 characters without sensitive information.' }
    spec.vision = { goal }
  }
  if (draft.launch) {
    const stack = cleanStack(draft.stack ?? { frontend: '', backend: '' })
    const error = validateStack(stack, zh)
    if (error) return { error }
    spec.stack = stack
  }
  if (draft.repairLimit !== undefined) {
    if (![0, 1, 2, 3].includes(draft.repairLimit))
      return { error: zh ? '每个折页的修复次数应为 0 至 3 次。' : 'Choose up to three repairs per Fold.' }
    spec.repairLimit = draft.repairLimit
  }
  return { spec }
}
