import path from 'node:path'
import { type LanguageModel, type ModelMessage } from 'ai'
import type { AgentEvent } from '../events'
import { countToolImages } from '../context/images'
import { relayImages, visionCacheDir, VisionRelayCache, type ImageDescription } from '../context/vision-relay'
import { isLocalModel, isRemoteSelfHosted, THINKING_OPTION_NS } from '../provider/connection-model'

export interface VisionRelayDeps {
  /** the session model gets pictures itself: no relay */
  vision: boolean
  /** the configured relay model id (trimmed), if any */
  relayId: string | undefined
  resolveModel?: (id: string) => { model: LanguageModel; id: string }
  home: string
  /** a fast (thinking-off) description pass on a local relay model */
  fastVision: boolean
  maxPixels: number
}

/** the relay model id for a text-only session model (BL-054b) */
export function relayIdOf(vision: boolean, relay: unknown): string | undefined {
  return !vision && typeof relay === 'string' && relay.trim() ? relay.trim() : undefined
}

/** BL-054b: describes images for a text-only session model with a vision relay model (resolved on first use, cached on disk) */
export function createVisionRelay(d: VisionRelayDeps) {
  const { relayId, maxPixels } = d
  /** BL-054b: relay model for a text-only session model (resolved on first use) */
  let relayModel: { model: LanguageModel; id: string } | undefined
  let relayError: string | undefined
  const relayCache = new VisionRelayCache(visionCacheDir(d.home))
  /** images already announced in a vision.relay event (each once per session) */
  const relayAnnounced = new Set<string>()
  /** descriptions for the context's images (empty without a relay); yields vision.relay + usage for new work */
  async function* relayFor(messages: ModelMessage[], signal?: AbortSignal): AsyncGenerator<AgentEvent, Map<string, ImageDescription> | undefined> {
    if (!relayId || !countToolImages(messages)) return undefined
    if (!relayModel && !relayError) {
      try {
        if (!d.resolveModel) throw new Error('no model resolver')
        relayModel = d.resolveModel(relayId)
      } catch (e: any) {
        relayError = String(e?.message ?? e)
        yield { type: 'vision.relay', model: relayId, described: [], failed: [{ path: '', name: '', error: `Vision relay ${relayId} unavailable: ${relayError}` }], cached: 0, durationMs: 0 }
      }
    }
    if (!relayModel) return undefined
    const relayFast = isLocalModel(relayModel.model) && d.fastVision
    const r = await relayImages(messages, { model: relayModel.model, id: relayModel.id, cache: relayCache, signal, maxPixels, compactImages: isRemoteSelfHosted(relayModel.model), ...(relayFast ? { providerOptions: { [THINKING_OPTION_NS]: { thinking: 'off' } } } : {}) })
    const fresh = r.fresh.filter((x) => !relayAnnounced.has(x.path))
    const failed = r.failed.filter((x) => !relayAnnounced.has(x.path))
    for (const x of [...fresh, ...failed]) relayAnnounced.add(x.path)
    // a cached description first used in this session is announced too (the chip says who described it)
    const reused = [...r.descriptions.keys()].filter((p) => !relayAnnounced.has(p))
    for (const p of reused) relayAnnounced.add(p)
    if (fresh.length || failed.length || reused.length)
      yield { type: 'vision.relay', model: relayModel.id, described: [...fresh, ...reused.map((p) => ({ path: p, name: path.basename(p) }))], failed, cached: reused.length, durationMs: r.durationMs }
    if (r.usage) yield { type: 'usage', inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, durationMs: r.durationMs, model: relayModel.id }
    return r.descriptions
  }
  return { relayFor }
}
