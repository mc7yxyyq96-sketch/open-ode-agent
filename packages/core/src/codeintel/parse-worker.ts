/**
 * BL-070b: worker-thread entry for RepoMap parsing. Receives `ParseJob`s and answers `ParseReply`s, so scanning a
 * big repo never blocks the server's event loop. Started by `parse-pool.ts`; bundled as its own file in the
 * desktop app (`out/main/repo-map-worker.js`). BL-070c: also builds the link graph and runs PageRank (`GraphJob`).
 */
import { parentPort } from 'node:worker_threads'
import { runParseJob, type ParseJob } from './parse'
import { packedBuffers, runGraphJob, type GraphJob } from './graph'

parentPort?.on('message', (job: ParseJob | GraphJob) => {
  if ('type' in job) {
    const r = runGraphJob(job)
    // hand the typed arrays over instead of copying them
    parentPort!.postMessage(r, r.type === 'rank' && r.ranks ? [r.ranks.buffer as ArrayBuffer] : r.type === 'graph' ? packedBuffers(r.graph) : [])
    return
  }
  void runParseJob(job).then(
    (r) => parentPort!.postMessage(r),
    (e) => parentPort!.postMessage({ id: job.id, files: job.items.map(() => null), ms: 0, error: String(e?.message ?? e) }),
  )
})
parentPort?.postMessage({ ready: true })
