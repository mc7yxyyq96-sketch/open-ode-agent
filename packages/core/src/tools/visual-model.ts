import { modelAcceptsImages } from '../context/images'
import type { Session, SessionOptions } from '../engine/types'
import { relayIdOf } from '../engine/vision-relay'
import type { VisionReviewer } from './vision-review'

type Options = Pick<SessionOptions, 'model' | 'modelId' | 'vision' | 'resolveModel'>

/** Resolve only the parent session's active image destination. No model IDs,
 * URLs or credentials supplied by the page or a worker are accepted here. */
export async function resolveVisualReviewer(source?: Session | Options): Promise<VisionReviewer | undefined> {
  if (!source) return
  try {
    if ('permissions' in source) return await source.resolveVisualReviewer?.()
    const { model, vision } = source
    if ((vision?.maxImages ?? 4) < 2 || (vision?.maxPixels && vision.maxPixels < 1024 * 720)) return
    const id = source.modelId ?? (typeof model === 'string' ? model : model.provider + '/' + model.modelId)
    const direct = modelAcceptsImages(id, vision?.enabled)
    const relay = relayIdOf(direct, vision?.relay)
    const candidate = direct ? { model, id } : relay ? source.resolveModel?.(relay) : undefined
    if (!candidate?.id || !candidate.model || /^mock\//i.test(candidate.id)) return
    return candidate
  } catch { return }
}
