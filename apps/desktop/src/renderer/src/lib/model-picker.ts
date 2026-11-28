/**
 * BL-050b: model picker groups. One group per provider: built-ins first (named after the saved
 * connection that backs them, if any), then each saved connection with its enabled models.
 * Pure, so it is unit-tested without React.
 */
export interface PickerProvider {
  id: string
  label?: string
  models: string[]
  available: boolean
  keyEnv?: string
  connection?: { id: string; preset: string; protocol: string; tint?: string; enabled?: boolean; keySource?: string }
  /** feat/model-picker: display name, one-line description and badge per model (from the provider's model list) */
  modelInfo?: Record<string, { name?: string; description?: string; badge?: string; kind?: 'image' | 'video' }>
  /** BL-MODE-6: the model this provider recommends for Coding chats */
  codingModel?: string
  /** t261u: a keyless model server (Ollama, LM Studio…) that did not answer just now */
  reachable?: false
}

export interface PickerItem {
  /** `provider|model` */
  id: string
  label: string
  section: string
  disabled: boolean
  checked: boolean
  description?: string
  /** brand tint for the group dot (connections) */
  tint?: string
  /** feat/model-picker: the model's display name (else the raw id in `label`), its one-line summary and badge */
  name?: string
  summary?: string
  badge?: string
  /** 对话 / 图片 / 视频: an image or video model turns the chat's messages into generation prompts */
  group?: MediaGroup
  /** t186u: the chat's current model, no longer usable (kept so nothing switches silently) */
  unavailable?: boolean
}

export type MediaGroup = 'chat' | 'image' | 'video'
export const GROUP_ORDER: MediaGroup[] = ['chat', 'image', 'video']
/** the group of `provider|model` (image / video when the server marks the model so) */
export function modelGroup(providers: PickerProvider[], current?: string): MediaGroup {
  const bar = current?.indexOf('|') ?? -1
  if (bar <= 0) return 'chat'
  return providers.find((x) => x.id === current!.slice(0, bar))?.modelInfo?.[current!.slice(bar + 1)]?.kind ?? 'chat'
}

/** BL-MODE-6: badge on a provider's coding model in Coding chats (translated where it is shown) */
export const CODING_PICK = 'Coding pick'

export const isConnectionId = (id: string) => id.startsWith('conn:')

/** Section title: the connection name, else a readable built-in name. */
export function providerLabel(p: Pick<PickerProvider, 'id' | 'label'>): string {
  if (p.label) return p.label
  return ({ deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', mock: 'Mock (scripted)' } as Record<string, string>)[p.id] ?? p.id
}

/** Why a group can't be used yet (shown under its models). */
export function unavailableHint(p: PickerProvider): string | undefined {
  if (p.available) return undefined
  // t186u: never an env var name in the UI
  if (p.connection?.enabled === false) return 'Connection is off'
  if (isConnectionId(p.id) && !p.models.length) return 'No models enabled'
  return 'Add a key on Connections'
}

/** t186u: a provider the user can use right now (a working key, a reachable local server — t261u: a
 * stopped one is left out too) */
export const providerUsable = (p: PickerProvider) => p.available && p.reachable !== false && p.connection?.enabled !== false && p.models.length > 0

/**
 * Items for the picker: only models the user can use right now (t186u). Providers without a key, turned-off or
 * empty connections, and an unrunnable mock are left out entirely. `current` is the session's `provider|model`;
 * when it is no longer usable (key removed, model turned off) it alone stays listed, checked and marked
 * unavailable, so nothing switches silently.
 * `media`: also list image / video models (the chat composer); other pickers (schedules, best-of, roles) list chat models only.
 * `connectedOnly` (t261u, the composer's model menu): never list a model that is not connected, not even the current one
 * (the pill still names it).
 */
export function modelPickerItems(providers: PickerProvider[], current?: string, o: { coding?: boolean; media?: boolean; connectedOnly?: boolean } = {}): PickerItem[] {
  const bar = current?.indexOf('|') ?? -1
  const curProv = bar > 0 ? current!.slice(0, bar) : ''
  const curModel = bar > 0 ? current!.slice(bar + 1) : ''
  const item = (p: PickerProvider, m: string, gone?: boolean): PickerItem => {
    const info = p.modelInfo?.[m]
    const group: MediaGroup = info?.kind ?? 'chat'
    const hint = gone ? (unavailableHint(p) ?? 'No longer available') : undefined
    return {
      id: `${p.id}|${m}`,
      label: m,
      section: providerLabel(p),
      disabled: !!gone,
      checked: current === `${p.id}|${m}`,
      ...(gone ? { unavailable: true } : {}),
      ...(hint ? { description: hint } : {}),
      ...(p.connection?.tint ? { tint: p.connection.tint } : {}),
      ...(info?.name ? { name: info.name } : {}),
      ...(info?.description ? { summary: info.description } : {}),
      ...(info?.kind ? { badge: info.kind === 'image' ? MEDIA_BADGE.image : MEDIA_BADGE.video } : info?.badge ? { badge: info.badge } : o.coding && p.codingModel === m ? { badge: CODING_PICK } : LOCAL_PRESETS.has(p.connection?.preset ?? '') ? { badge: LOCAL_BADGE } : {}),
      ...(o.media ? { group } : {}),
    }
  }
  const items = providers.filter(providerUsable).flatMap((p) => p.models.filter((m) => o.media || !p.modelInfo?.[m]?.kind).map((m) => item(p, m)))
  if (curProv && curModel && !items.some((it) => it.id === current)) {
    const p = providers.find((x) => x.id === curProv) ?? { id: curProv, models: [], available: false }
    const usable = providerUsable(p) && p.models.includes(curModel)
    if (!usable && o.connectedOnly) return o.media ? GROUP_ORDER.flatMap((g) => items.filter((it) => (it.group ?? 'chat') === g)) : items
    // a usable current media model hidden by `media: false` is still the pick; an unusable one is marked
    const at = items.findIndex((it) => it.section === providerLabel(p))
    const cur = item(p, curModel, !usable)
    if (at >= 0) items.splice(items.filter((it) => it.section === providerLabel(p)).length + at, 0, cur)
    else items.push(cur)
  }
  // 对话 first, then 图片, then 视频 (stable within a group, so providers keep their order)
  return o.media ? GROUP_ORDER.flatMap((g) => items.filter((it) => (it.group ?? 'chat') === g)) : items
}

/** tag on models from a server on this computer (Ollama, LM Studio) */
export const LOCAL_BADGE = 'Local'
const LOCAL_PRESETS = new Set(['ollama', 'lmstudio'])

/** the chip's short name: display name, else the bare model id (the provider stays in the tooltip) */
export function modelChipShort(providers: PickerProvider[], current?: string): string {
  const bar = current?.indexOf('|') ?? -1
  if (bar <= 0) return ''
  const prov = current!.slice(0, bar)
  const model = current!.slice(bar + 1)
  return providers.find((x) => x.id === prov)?.modelInfo?.[model]?.name ?? model.split('/').pop()!
}

/** badges on media models (translated where shown) */
export const MEDIA_BADGE = { image: 'Image', video: 'Video' } as const

/** Short label for the model chip: the display name when the server has one, else `model` or `model · Connection`. */
export function modelChipLabel(providers: PickerProvider[], current?: string): string {
  const bar = current?.indexOf('|') ?? -1
  if (bar <= 0) return ''
  const prov = current!.slice(0, bar)
  const model = current!.slice(bar + 1)
  const p = providers.find((x) => x.id === prov)
  const name = p?.modelInfo?.[model]?.name
  if (name) return name
  return isConnectionId(prov) ? `${model} · ${p ? providerLabel(p) : 'removed connection'}` : model
}

/** t187u: the "Default" row: in Coding space prefers a configured coding model, else the first usable provider's default */
export function defaultPickId(providers: (PickerProvider & { defaultModel?: string })[], o: { coding?: boolean } = {}): string | undefined {
  const usable = providers.filter((p) => providerUsable(p) && p.id !== 'mock')
  if (o.coding) {
    const coder = usable.find((x) => x.codingModel && x.models.includes(x.codingModel))
    if (coder?.codingModel) return `${coder.id}|${coder.codingModel}`
  }
  const p = usable[0]
  if (!p) return undefined
  const m = p.defaultModel && p.models.includes(p.defaultModel) ? p.defaultModel : p.models.find((x) => !p.modelInfo?.[x]?.kind)
  return m ? `${p.id}|${m}` : undefined
}
