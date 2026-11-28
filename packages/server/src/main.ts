/**
 * Server entry point. Under Electron's utilityProcess it reports {url, token} to the parent over parentPort;
 * standalone (`node --import tsx main.ts`) it prints one JSON line.
 *
 * Enterprise / intranet mode: the policy (~/.ode/enterprise.json + the administrator's managed file) is applied in
 * this process before anything listens — the outbound allowlist guards every socket and fetch, model traffic is
 * masked, and the local stores are sealed with the data key. Under Electron the main process unwraps the data key
 * with the OS keychain (safeStorage) and sends it here over parentPort (`{ type: 'data-key' }`) before start-up.
 */
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { applyEnterprisePolicy, configureCodeIndexWatch, configureRepoMapCache, configureRepoMapWorkers, defaultRepoMapCacheDir, odeHome, repoMapEnvOff, sourceRepoMapWorker, stopCodeIndexWatch, type EnterprisePolicy } from '@ode/core'
import { startServer } from './index'
import { applyKeyMessage, keyMessageAck } from './connections-routes'

const parentPort = (process as any).parentPort as { postMessage(m: unknown): void; on(ev: 'message', fn: (e: { data: unknown }) => void): void } | undefined
// BL-050a: connection keys arrive from the main process (OS keychain) and live only in memory
const connectionKeys = new Map<string, string>()
let onKeysChanged: (() => void) | undefined
let keysDirtyBeforeStart = false
let stopRequested = false
let stopping = false
let stopServer: (() => void) | undefined
let gotDataKey: (() => void) | undefined
/** the data key from the main process stays in this process's memory only (never written to disk or logs) */
const env: NodeJS.ProcessEnv = { ...process.env }
parentPort?.on('message', (e) => {
  const m = e.data as { type?: unknown; key?: unknown } | null
  if (m && typeof m === 'object' && m.type === 'stop') {
    stopRequested = true
    stopServer?.()
    return
  }
  if (m && typeof m === 'object' && m.type === 'data-key') {
    if (typeof m.key === 'string' && m.key) env.ODE_DATA_KEY = m.key
    gotDataKey?.()
    return
  }
  if (applyKeyMessage(connectionKeys, e.data, () => (onKeysChanged ? onKeysChanged() : (keysDirtyBeforeStart = true)))) {
    const ack = keyMessageAck(e.data)
    if (ack) parentPort.postMessage(ack)
  }
})

// the desktop says it will send the key; wait for it (a short timeout: start without, the page then says why)
if (parentPort && process.env.ODE_DATA_KEY_VIA_PORT === '1') await new Promise<void>((r) => ((gotDataKey = r), setTimeout(r, 10_000).unref?.()))
delete process.env.ODE_DATA_KEY_VIA_PORT

const dataDir = process.env.ODE_DATA_DIR?.trim() || odeHome(process.env, os.homedir())
const apply = (policy?: EnterprisePolicy) => applyEnterprisePolicy({ ...(policy ? { policy } : {}), dataDir, env })
const enterprise = apply()
if (enterprise.storage.state === 'unavailable') process.stderr.write(`ode: local data is not encrypted: ${enterprise.storage.reason}\n`)
delete env.ODE_DATA_KEY

// BL-070b: RepoMap/code tools parse in worker threads (bundled `repo-map-worker.js` next to this file under
// Electron, the TypeScript source with the same tsx flags standalone) and keep a warm cache on disk
configureRepoMapCache({ dir: repoMapEnvOff('ODE_REPO_MAP_CACHE') ? null : defaultRepoMapCacheDir(os.homedir()) })
if (!repoMapEnvOff('ODE_REPO_MAP_WORKER')) {
  const bundled = new URL('./repo-map-worker.js', import.meta.url)
  configureRepoMapWorkers(bundled.protocol === 'file:' && fs.existsSync(fileURLToPath(bundled)) ? { url: bundled } : sourceRepoMapWorker())
}
// BL-070c watch: folders the code tools indexed are also watched for edits made outside the agent
// (ODE_CODE_INDEX_WATCH=0 turns this and the after-edit refresh off)
configureCodeIndexWatch({ files: !repoMapEnvOff('ODE_CODE_INDEX_WATCH') })

const srv = await startServer({ port: Number(process.env.ODE_SERVER_PORT ?? 0), connectionKeys, enterprise, enterpriseApply: (p) => apply(p) })
const stop = () => {
  if (stopping) return
  stopping = true
  void srv.close().then(() => (stopCodeIndexWatch(), process.exit(0)))
}
stopServer = stop
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
if (stopRequested) {
  stop()
} else {
  onKeysChanged = () => srv.notifyKeysChanged()
  if (keysDirtyBeforeStart) {
    keysDirtyBeforeStart = false
    srv.notifyKeysChanged()
  }
  const info = { type: 'ready', url: srv.url, token: srv.token, storage: enterprise.storage.state }
  if (parentPort) parentPort.postMessage(info)
  else process.stdout.write(`${JSON.stringify(info)}\n`)
}
