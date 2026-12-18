/**
 * Pure + async helpers for switching models without bleeding another model's thinking effort,
 * rolling back failed session updates, syncing new context window usage, reconciling picks after
 * connection changes, and filtering `/model` slash options to usable chat models.
 */
import type { ChatState } from '@ode/client'
import { rememberedEffort, type SavedPick } from './effort-memory'
import { defaultPickId, providerLabel, providerUsable, type PickerProvider } from './model-picker'
import type { SlashOption } from './picker'
import { levelsFor, type Thinking } from './thinking'

type StorageLike = Pick<globalThis.Storage, 'getItem' | 'setItem'>
type FullProvider = PickerProvider & { defaultModel?: string; thinking?: string[]; modelThinking?: Record<string, string[]> }

export interface ModelSwitchPlan {
  provider: string
  model: string
  /** Effort for the UI state & server session (`null` when never explicitly saved for this model). */
  thinking: Thinking | null
  /** SavedPick payload for `spacePick.save` (`thinking` omitted when never explicitly saved so EFFORT_BY_MODEL_KEY is not polluted). */
  savePick: SavedPick
}

/**
 * Compute the target state for switching to `provider|model`.
 * Never carries over `pick.thinking` from an unrelated model into `EFFORT_BY_MODEL_KEY`.
 */
export function planModelSwitch(providers: FullProvider[], storage: StorageLike | undefined, value: string): ModelSwitchPlan {
  const bar = value.indexOf('|')
  const provider = bar > 0 ? value.slice(0, bar) : value
  const model = bar > 0 ? value.slice(bar + 1) : ''
  const saved = rememberedEffort(storage, provider, model)
  const levels = levelsFor(providers, provider, model)
  const hasValidSaved = saved !== undefined && (saved === null || levels.includes(saved))
  const thinking: Thinking | null = hasValidSaved ? (saved ?? null) : null
  return {
    provider,
    model,
    thinking,
    savePick: hasValidSaved ? { provider, model, thinking } : { provider, model },
  }
}

export interface SessionSwitchDeps<D extends { context?: ChatState['context'] }> {
  pick: SavedPick | undefined
  providers: FullProvider[]
  storage: StorageLike | undefined
  sessionId?: string
  updateSession?: (id: string, patch: { provider?: any; model?: string; thinking?: Thinking | null }) => Promise<D>
  current?: (reply?: D) => boolean
  setPick: (p: SavedPick | undefined) => void
  savePick: (p: SavedPick) => void
  saveThinking: (t: Thinking | null) => void
  onUpdated: (d: D) => void
  onError: (msg: string | undefined) => void
}

/** Switch model with optimistic UI, effort isolation, context sync, and rollback on backend error. */
export async function applyModelSwitch<D extends { context?: ChatState['context'] }>(value: string, d: SessionSwitchDeps<D>): Promise<void> {
  if (d.current?.() === false) return
  const prev = d.pick
  const next = planModelSwitch(d.providers, d.storage, value)
  d.setPick({ provider: next.provider, model: next.model, thinking: next.thinking })
  if (!d.updateSession || !d.sessionId) {
    d.savePick(next.savePick)
    return
  }
  try {
    const updated = await d.updateSession(d.sessionId, { provider: next.provider as any, model: next.model, thinking: next.thinking })
    if (d.current?.(updated) === false) return
    d.savePick(next.savePick)
    d.onUpdated(updated)
    d.onError(undefined)
  } catch (e: any) {
    if (d.current?.() === false) return
    d.setPick(prev)
    d.onError(e?.message ?? String(e))
  }
}

/** Switch thinking effort with optimistic UI and rollback on backend error. */
export async function applyThinkingSwitch<D extends { context?: ChatState['context'] }>(thinking: Thinking | null, d: SessionSwitchDeps<D>): Promise<void> {
  if (d.current?.() === false) return
  const prev = d.pick
  if (prev) d.setPick({ ...prev, thinking })
  if (!d.updateSession || !d.sessionId) {
    d.saveThinking(thinking)
    return
  }
  try {
    const updated = await d.updateSession(d.sessionId, { thinking })
    if (d.current?.(updated) === false) return
    d.saveThinking(thinking)
    d.onUpdated(updated)
    d.onError(undefined)
  } catch (e: any) {
    if (d.current?.() === false) return
    d.setPick(prev)
    d.onError(e?.message ?? String(e))
  }
}

/**
 * Check whether the active `pick` is still usable after Connections changed; if not, compute a usable fallback.
 */
export function reconcilePickAfterConnectionsChange(
  cur: SavedPick | undefined,
  providers: FullProvider[],
  o: { coding?: boolean } = {},
): { keep: boolean; nextValue?: string } {
  const curProv = cur ? providers.find((p) => p.id === cur.provider) : undefined
  if (cur && curProv && providerUsable(curProv) && cur.provider !== 'mock' && curProv.models.includes(cur.model)) {
    return { keep: true }
  }
  const fallback = defaultPickId(providers, o)
  return { keep: false, ...(fallback ? { nextValue: fallback } : {}) }
}

/**
 * Options for the `/model` slash command: empty while `busy` (disabling `/model` during a turn),
 * otherwise usable providers' chat models only.
 */
export function slashModelOptions(providers: PickerProvider[], busy: boolean): SlashOption[] {
  if (busy) return []
  return providers
    .filter(providerUsable)
    .flatMap((x) => x.models.filter((m) => !x.modelInfo?.[m]?.kind).map((m) => ({ value: `${x.id}|${m}`, label: m, description: providerLabel(x) })))
}
