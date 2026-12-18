/** Local simulation. Never reads saved model connections or sends external requests. */
import { replayWork } from './work-model-http'

globalThis.AI_SDK_LOG_WARNINGS = false
const replay = await replayWork()
console.log(JSON.stringify(replay, null, 2))
if (replay.result.status !== 'passed') process.exitCode = 1
