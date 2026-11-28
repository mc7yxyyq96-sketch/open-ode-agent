import fs from 'node:fs'
import path from 'node:path'
import type { LanguageModel, ModelMessage } from 'ai'
import { autoCompactLimit, contextMessages, contextWindowFor, DEFAULT_MAX_OUTPUT_TOKENS, estimateMessagesTokens, estimateTokens, estimateToolsTokens, safeCompactionIndex, THINKING_MAX_OUTPUT_TOKENS } from './context/compact'
import { isModelThinkingActive, type ReportedUsage } from './engine/model-call-prep'
import { SERVER_WINDOW_CAP } from './engine/types'
import type { AgentEvent } from './events'
import type { PermissionEngine } from './permission/engine'
import { classifyStreamError, extractUpstreamErrorMessage, keptModelLimit, type OnOverflow } from './resilience'
import { redactSecrets } from './secrets/redact'
import { CheckpointRecorder, type CheckpointErrorInfo, type CheckpointStore } from './session/checkpoints'
import type { SessionStore } from './session/store'

/**
 * Session-scoped "Always allow" rules (`sessionRules`) backed by `session.meta.sessionRules` (`extra` in SQLite),
 * so rebuilding a `Session` in memory mid-chat preserves "Always allow" approvals and `session-rule` audit tags.
 */
export function createSessionRules(store: SessionStore, id: string, permissions: PermissionEngine): Set<string> {
  const saved = (store.get(id)?.meta.sessionRules ?? []).filter((r): r is string => typeof r === 'string' && r.length > 0)
  const valid: string[] = []
  for (const r of saved) {
    try {
      permissions.addAllowRule(r)
      valid.push(r)
    } catch {
      // ignore corrupted saved rules
    }
  }
  const persist = (set: Set<string>) => {
    if (!store.get(id)) return
    try {
      store.updateMeta(id, { sessionRules: set.size ? [...set] : undefined })
    } catch {
      // best-effort session metadata persistence
    }
  }
  class PersistedSessionRules extends Set<string> {
    override add(value: string): this {
      const had = this.has(value)
      super.add(value)
      if (!had) persist(this)
      return this
    }
    override delete(value: string): boolean {
      const ok = super.delete(value)
      if (ok) persist(this)
      return ok
    }
    override clear(): void {
      const had = this.size > 0
      super.clear()
      if (had) persist(this)
    }
  }
  const set = new PersistedSessionRules()
  for (const r of valid) Set.prototype.add.call(set, r)
  const origSetRules = permissions.setRules.bind(permissions)
  permissions.setRules = (next) => {
    origSetRules(next)
    if (!set.size) return
    const allow = new Set(permissions.rules().allow ?? [])
    let changed = false
    for (const r of [...set]) {
      if (!allow.has(r)) {
        Set.prototype.delete.call(set, r)
        changed = true
      }
    }
    if (changed) persist(set)
  }
  return set
}

/** Checkpoint recorder that logs redacted snapshot/save failures safely without breaking edits or leaving mismatched `after` state. */
export function createSessionRecorder(checkpoints: CheckpointStore, sessionId: string, home?: string): CheckpointRecorder {
  return new CheckpointRecorder(checkpoints, sessionId, undefined, (info: CheckpointErrorInfo) => {
    if (!home) return
    try {
      const logFile = path.join(home, '.ode', 'logs', 'checkpoint-errors.jsonl')
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      const line = JSON.stringify({ ...info, sessionId, error: redactSecrets(info.error) }) + '\n'
      fs.appendFileSync(logFile, line, { mode: 0o600 })
    } catch {
      // best-effort diagnostic logging
    }
  })
}

/**
 * Wrap compaction model calls (both `doGenerate` and `doStream`) so generic `@ai-sdk` errors
 * (`"Failed to process error response"` / empty / HTML) surface the real upstream error details from `err.responseBody`,
 * sanitized via `redactSecrets`.
 */
export function wrapCompactionRun(
  model: LanguageModel,
  run: (wrappedModel: LanguageModel) => AsyncGenerator<AgentEvent, boolean>,
): AsyncGenerator<AgentEvent, boolean> {
  let capturedError: unknown
  const inner = model as any
  const wrapped =
    inner && typeof inner === 'object' && (typeof inner.doGenerate === 'function' || typeof inner.doStream === 'function')
      ? ({
          specificationVersion: inner.specificationVersion,
          get provider() {
            return inner.provider
          },
          get modelId() {
            return inner.modelId
          },
          get vendorId() {
            return inner.vendorId
          },
          get wireProtocol() {
            return inner.wireProtocol
          },
          get configuredThinking() {
            return inner.configuredThinking
          },
          get supportedUrls() {
            return inner.supportedUrls
          },
          doStream: async (opts: unknown) => {
            try {
              const res = await inner.doStream(opts)
              if (!res?.stream) return res
              const reader = (res.stream as ReadableStream<any>).getReader()
              const tapped = new ReadableStream({
                async pull(ctrl) {
                  try {
                    const next = await reader.read()
                    if (next.done) return ctrl.close()
                    if (next.value?.type === 'error') capturedError = next.value.error
                    ctrl.enqueue(next.value)
                  } catch (e) {
                    capturedError = e
                    ctrl.error(e)
                  }
                },
                cancel(reason) {
                  return reader.cancel(reason)
                },
              })
              return { ...res, stream: tapped }
            } catch (e) {
              capturedError = e
              throw e
            }
          },
          doGenerate: async (opts: unknown) => {
            try {
              return await inner.doGenerate(opts)
            } catch (e) {
              capturedError = e
              throw e
            }
          },
        } as unknown as LanguageModel)
      : model
  return (async function* () {
    const gen = run(wrapped)
    let next = await gen.next()
    while (!next.done) {
      const e = next.value
      if (e.type === 'context.compact_failed' && e.message !== 'Interrupted.' && e.message !== 'Nothing to compact yet.' && e.message !== 'Switch to a chat model before compacting.') {
        const msg = capturedError !== undefined ? classifyStreamError(capturedError).message : extractUpstreamErrorMessage(e.message)
        yield { ...e, message: msg }
      } else {
        yield e
      }
      next = await gen.next()
    }
    return next.value
  })()
}

export interface TokenStateDeps {
  store: SessionStore
  id: string
  model: LanguageModel
  customSystemPrompt: boolean
  systemText: () => string
  imageTokens: (msgs: ModelMessage[]) => number
  toolSchemas: () => ReadonlyArray<{ name: string; description?: string; schema?: unknown }>
}

export function createTokenState(d: TokenStateDeps) {
  let reported: ReportedUsage | undefined
  let cachedToolKey = ''
  let cachedToolTok = 0

  const toolTokens = (): number => {
    if ((d.model as any)?.provider === 'mock' || d.customSystemPrompt) return 0
    const list = d.toolSchemas()
    const key = list.map((t) => t.name).join(',')
    if (key !== cachedToolKey) {
      cachedToolKey = key
      cachedToolTok = estimateToolsTokens(list)
    }
    return cachedToolTok
  }

  const baseTokens = (): number => estimateTokens(d.systemText()) + toolTokens()

  const estimatedTokens = (): number => {
    const s = d.store.get(d.id)!
    const ctxMsgs = contextMessages(s.messages, s.meta.compactions)
    return baseTokens() + estimateMessagesTokens(ctxMsgs) + d.imageTokens(ctxMsgs)
  }

  const currentTokens = (): number => {
    const s = d.store.get(d.id)!
    if (reported && reported.count <= s.messages.length) {
      const base = reported.tokens + (reported.outputTokens ?? 0)
      const afterAssistant = reported.outputTokens !== undefined ? reported.count + 1 : reported.count
      if (afterAssistant >= s.messages.length) return base
      const tail = s.messages.slice(afterAssistant)
      return base + estimateMessagesTokens(tail) + d.imageTokens(tail)
    }
    return estimatedTokens()
  }

  const canCompactAuto = (): boolean => {
    const s = d.store.get(d.id)!
    const all = s.messages
    const prev = s.meta.compactions ?? []
    const rawIndex = all.length && all[all.length - 1]!.role === 'user' ? all.length - 1 : all.length
    return safeCompactionIndex(all, rawIndex) - (prev[prev.length - 1]?.index ?? 0) >= 2
  }

  const shouldAutoCompact = (window: number, threshold: number): boolean => {
    if (!canCompactAuto()) return false
    const reserved = isModelThinkingActive(d.model) ? THINKING_MAX_OUTPUT_TOKENS : DEFAULT_MAX_OUTPUT_TOKENS
    const limit = autoCompactLimit(window, threshold, reserved)
    const last = d.store.get(d.id)?.meta.compactions?.at(-1)
    const minGrowth = last ? Math.max(1_000, Math.floor(Math.min(window, limit) * 0.25)) : 0
    const postTarget = last ? Math.min(last.afterTokens + minGrowth, Math.max(last.afterTokens + 1_000, window - 1_024)) : 0
    const effectiveLimit = last ? Math.max(limit, postTarget) : limit
    return currentTokens() >= effectiveLimit
  }

  return {
    toolTokens,
    baseTokens,
    estimatedTokens,
    currentTokens,
    canCompactAuto,
    shouldAutoCompact,
    setReported: (r: ReportedUsage | undefined) => {
      reported = r
    },
    resetReported: () => {
      reported = undefined
    },
  }
}

export function resolveSessionWindow(o: {
  store: SessionStore
  id: string
  modelId: string
  explicit?: number
  probed?: number
  fallback?: number
}): number {
  if (o.explicit !== undefined) return contextWindowFor(o.modelId, o.explicit)
  const base = contextWindowFor(o.modelId, o.probed ? Math.min(o.probed, SERVER_WINDOW_CAP) : o.fallback)
  return keptModelLimit(o.store.get(o.id)?.meta, o.modelId, base)
}

export function createSessionOverflow(d: {
  window: () => number
  setWindow: (n: number) => void
  keepLimit: (n: number) => void
  autoCompact: boolean
  currentTokens: () => number
  baseTokens?: () => number
  canCompactAuto: () => boolean
  compact: (signal?: AbortSignal) => AsyncGenerator<AgentEvent, boolean>
}): OnOverflow {
  return async function* (limit, signal) {
    const prev = d.window()
    if (limit !== undefined && limit < prev) {
      d.setWindow(limit)
      d.keepLimit(limit)
    } else if (limit === undefined) {
      const base = d.baseTokens?.() ?? 0
      const floor = Math.max(4_096, Math.ceil(base * 1.5) + 4_096)
      const cur = d.currentTokens()
      if (cur >= Math.max(floor, Math.floor(prev * 0.25))) {
        const clamped = Math.max(floor, Math.floor(cur * 0.85))
        if (clamped < prev) d.setWindow(clamped)
      }
    }
    if (!d.autoCompact) return 'off'
    if (d.canCompactAuto()) return (yield* d.compact(signal)) ? 'compacted' : 'failed'
    return limit !== undefined && d.window() < prev && d.currentTokens() + 1_024 < d.window() ? 'compacted' : 'failed'
  }
}
