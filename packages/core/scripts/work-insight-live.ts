// Optional live integration check. The configured provider can bill for requests.
import { runInsight } from './work-insight'

globalThis.AI_SDK_LOG_WARNINGS = false
const result = await runInsight(process.env)
console.log(JSON.stringify(result, null, 2))
if (result.status === 'failed') process.exitCode = 1
