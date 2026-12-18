// Optional live model exercise. Your configured service may bill for requests.
import { runCouncil } from './work-council'

globalThis.AI_SDK_LOG_WARNINGS = false
const result = await runCouncil(process.env)
console.log(JSON.stringify(result, null, 2))
if (result.status === 'failed') process.exitCode = 1
