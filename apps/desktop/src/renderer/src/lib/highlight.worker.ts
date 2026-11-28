// BL-011: Shiki tokenizing and word-diff pairing run here, off the renderer's main thread, so a
// 2,000-line diff never blocks input or scrolling while it highlights.
import { handleWork, type WorkRequest } from './work'

self.onmessage = async (e: MessageEvent<WorkRequest>) => {
  self.postMessage(await handleWork(e.data))
}
