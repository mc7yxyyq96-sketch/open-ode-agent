import { runField } from './work-field'
globalThis.AI_SDK_LOG_WARNINGS = false
const result = await runField(process.env, { canvas: process.argv.includes('--canvas') })
console.log(JSON.stringify(result, null, 2))
if (result.status === 'failed') process.exitCode = 1
