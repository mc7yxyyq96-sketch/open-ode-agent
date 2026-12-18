// Optional live integration check. The configured provider can bill for requests.
import { runEndurance } from './work-endurance'

globalThis.AI_SDK_LOG_WARNINGS = false
const result = await runEndurance(process.env)
console.log(JSON.stringify(result, null, 2))
if (result.status === 'failed') process.exitCode = 1
