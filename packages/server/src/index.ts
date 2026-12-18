import { serve } from '@hono/node-server'
import { createApp, generateToken, type AppOptions } from './app'
import type { ActivityEvent } from './protocol'

export * from './protocol'
export type { ApprovalDiffFile, ApprovalDiffResponse, ApprovalDiffRow, InboxApproval, InboxClosed, InboxQuestion, InboxItem as WaitingItem, InboxResponse as WaitingResponse } from './protocol-approvals'
export { closedApprovals, inboxInput, openApprovals } from './approvals-routes'
export { applyKeyMessage, keyMessageAck, summarizeConnection } from './connections-routes'
export { modelSwitchChoices, modelSwitchTarget, type ModelSwitch } from './model-switch'
export type { MemoryProfileResponse, ReviewedMemoryEntry, LearnedFactEntry, MemoryLearnedResponse, MemoryReviewBody, MemoryReviewResponse } from './memory-profile'
export type { MemorySessionChangeEntry, MemorySessionChangeItemEntry } from './protocol-memory-sessions'
export type { LongTasksBody, LongTasksView } from './protocol-long-tasks'
export type { RiskConsentNeeded, RiskDisableBody, RiskEnableBody, RiskSwitchEntry, RiskSwitchesResponse } from './protocol-risk'
export type * from './protocol-enterprise'
export type * from './protocol-refine'
export type * from './protocol-selfimprove'
export { exitCodeFor, HEADLESS_DENY, headlessAction, type HeadlessAction } from './headless'
export { createApp, generateToken, waitingText, resumedNote, VERSION, permissionRuleSources, type AppOptions } from './app'
export type * from './protocol-auto-archive' // 自动归档
export type * from './protocol-auto-review'
export { autoArchiveRoutes } from './auto-archive-routes'
export { RecentAnswers } from './recent-answers'
export { HINT_MIN_LENGTH, hintHash, secretHints, type SecretHintsResponse } from './secret-hints' // (+ hints only for 16+ characters)

export interface StartOptions extends Omit<AppOptions, 'token' | 'allowedHosts'> {
  token?: string
  /** Opt out when embedding the server for a separate command or tool. */
  recoverWork?: boolean
  /** 0 = random free port */
  port?: number
}

export interface RunningServer {
  url: string
  port: number
  token: string
  close(): Promise<void>
  /** activity lines in-process (returns unsubscribe) */
  onActivity(fn: (a: ActivityEvent) => void): () => void
  /** Notify the server that in-memory connection keys changed over IPC (invalidates idle sessions). */
  notifyKeysChanged(): void
}

/** Start the HTTP + SSE server on 127.0.0.1 only. */
export function startServer(o: StartOptions = {}): Promise<RunningServer> {
  const token = o.token ?? generateToken()
  let port = 0
  const { app, close: closeApp, onActivity, notifyKeysChanged, recoverWork } = createApp({ ...o, token, allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`] })
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: o.port ?? 0 }, (info) => {
      port = info.port
      // Desktop sends its first keychain snapshot only after the ready event.
      // A one-shot CLI command does not own the user's background work.
      const desktop = !!(process as { parentPort?: unknown }).parentPort
      if (!desktop && o.recoverWork !== false) recoverWork()
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        token,
        onActivity,
        notifyKeysChanged() {
          notifyKeysChanged()
          if (desktop && o.recoverWork !== false) recoverWork()
        },
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res())
            ;(server as any).closeAllConnections?.()
          }).then(closeApp),
      })
    })
    server.on('error', reject)
  })
}
export type * from './protocol-presets' // 预设
export { presetRoutes, presetSessionOpts } from './preset-routes'
export { builtinProviderModels, coldContextUsage, isCustomRelayConnection, isValidModelThinking, modelLevelsFor, resolveBuiltinBackings } from './session-helpers'
