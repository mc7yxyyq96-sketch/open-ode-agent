/**
 * feat/model-picker: the picker remembers the last model + thinking effort on this device. The pick is the
 * default for new chats, and each model keeps its own effort (switching back to a model brings its level back),
 * the way Claude Code saves an effort per model. A chat's own level lives on the session (server side).
 */
import { THINKING_ORDER, type Thinking } from './thinking'

export const LAST_PICK_KEY = 'agent.modelPick'
export const EFFORT_BY_MODEL_KEY = 'agent.effortByModel'

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>
export interface SavedPick {
  provider: string
  model: string
  thinking?: Thinking | null
}

const isLevel = (v: unknown): v is Thinking => typeof v === 'string' && (THINKING_ORDER as string[]).includes(v)
function read(s: Storage | undefined, key: string): unknown {
  try {
    const raw = s?.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}


export function loadLastPick(s: Storage | undefined): SavedPick | undefined {
  const v = read(s, LAST_PICK_KEY) as Partial<SavedPick> | undefined
  if (!v || typeof v.provider !== 'string' || typeof v.model !== 'string' || !v.provider || !v.model) return undefined
  return { provider: v.provider, model: v.model, thinking: isLevel(v.thinking) ? v.thinking : null }
}

export function saveLastPick(s: Storage | undefined, p: SavedPick): void {
  try {
    const json = JSON.stringify({ provider: p.provider, model: p.model, thinking: p.thinking ?? null })
    s?.setItem(LAST_PICK_KEY, json)
    if (p.thinking !== undefined) {
      const all = (read(s, EFFORT_BY_MODEL_KEY) as Record<string, string | null> | undefined) ?? {}
      all[`${p.provider}|${p.model}`] = p.thinking
      s?.setItem(EFFORT_BY_MODEL_KEY, JSON.stringify(all))
    }
  } catch {
    // storage full or blocked: the pick still works for this run
  }
}

/** The effort last used with this model (null = provider default), or undefined when it has none saved. */
export function rememberedEffort(s: Storage | undefined, provider: string, model: string): Thinking | null | undefined {
  const all = read(s, EFFORT_BY_MODEL_KEY) as Record<string, unknown> | undefined
  const key = `${provider}|${model}`
  if (!all || !(key in all)) return undefined
  const v = all[key]
  return isLevel(v) ? v : null
}

/**
 * The pick a new chat starts with: the saved one while its provider can still run that model, else the server's
 * default. A saved level the model no longer supports is dropped (the provider default applies).
 */
export function startPick(
  saved: SavedPick | undefined,
  providers: { id: string; models: string[]; available: boolean; defaultModel?: string; thinking?: string[]; modelThinking?: Record<string, string[]> }[],
  fallback: SavedPick | undefined,
): SavedPick | undefined {
  if (!saved) return fallback
  const p = providers.find((x) => x.id === saved.provider)
  if (!p?.available || !p.models.includes(saved.model)) return fallback
  const levels = p.modelThinking?.[saved.model] ?? p.thinking ?? []
  return { ...saved, thinking: saved.thinking && levels.includes(saved.thinking) ? saved.thinking : null }
}

type PresetProvider = Parameters<typeof startPick>[1][number] & { codingModel?: string }

/**
 * BL-MODE-6: the pick a new chat starts with: the saved pick, else the provider's coding model (a strong coder),
 * else its default model.
 */
export function newChatPick(s: Storage | undefined, providers: PresetProvider[], defaultProvider?: string): SavedPick | undefined {
  const p = providers.find((x) => x.id === defaultProvider)
  const model = p && (p.codingModel && p.models.includes(p.codingModel) ? p.codingModel : p.defaultModel || p.models[0])
  return startPick(loadLastPick(s), providers, p && model ? { provider: p.id, model } : undefined)
}
