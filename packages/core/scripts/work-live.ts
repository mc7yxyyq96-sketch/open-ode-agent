/**
 * Billable check. See docs/work-models.zh-CN.md for separate role endpoints.
 * node --import tsx packages/core/scripts/work-live.ts
 */
import { runWorkCheck } from './work-model-check'

globalThis.AI_SDK_LOG_WARNINGS = false
const result = await runWorkCheck(process.env)
if (result.status === 'skipped') {
  console.log('SKIP  Set ODE_WORK_BASE_URL, ODE_WORK_MODEL and ODE_WORK_API_KEY to run the billable general task check.')
} else {
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'failed') process.exitCode = 1
}
