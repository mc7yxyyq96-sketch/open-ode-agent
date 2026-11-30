/**
 * The critic: a cheap, local screen that refuses a candidate before it is evaluated when it looks like it games the
 * evaluation set instead of improving the agent (RRSI's "critic" step). It never calls a model.
 */
import { memorySecretReason } from '../memory'
import type { EvalTask } from './evalset'
import { PLACEHOLDER_RE } from './common'

const GAMING = /\b(?:evaluation (?:set|task|harness)|eval ?set|grader|graded|benchmark|scoring (?:script|check)|test harness|check command)\b|评测集|评测任务|打分|评分脚本/i
const WINDOW = 48

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** reasons to refuse `text` (empty = fine). `before` = the text it replaces, so wording that was already there is not held against it */
export function criticReasons(text: string, tasks: EvalTask[], before = ''): string[] {
  const out: string[] = []
  const t = norm(text)
  const b = norm(before)
  const fresh = (needle: string) => t.includes(needle) && !b.includes(needle)
  if (PLACEHOLDER_RE.test(text)) out.push('it contains a masking placeholder')
  const secret = memorySecretReason(text)
  if (secret) out.push(secret)
  if (GAMING.test(text) && !GAMING.test(before)) out.push('it talks about the evaluation instead of the work')
  for (const task of tasks) {
    if (task.id.length >= 6 && fresh(task.id.toLowerCase())) out.push(`it names the task ${task.id}`)
    if (task.check && task.check.length >= 12 && fresh(norm(task.check))) out.push(`it quotes the check of ${task.id}`)
    const p = norm(task.prompt)
    for (let i = 0; i + WINDOW <= p.length; i += 16) {
      if (fresh(p.slice(i, i + WINDOW))) {
        out.push(`it copies the prompt of ${task.id}`)
        break
      }
    }
  }
  return [...new Set(out)]
}
