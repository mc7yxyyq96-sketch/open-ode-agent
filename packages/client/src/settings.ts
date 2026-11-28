/**
 * BL-104: session settings notices. `session.updated` carries the whole state (mode, provider/model,
 * thinking); the transcript should say what changed, by the names people know (connection name, not
 * `conn:<id>`). Pure, shared by the desktop and any other client.
 */
export type SettingsField = 'mode' | 'model' | 'thinking' | 'memory' | 'experience'

export interface SessionSettings {
  mode: string
  provider: string
  model: string
  /** saved connection name for `conn:` (or connection-backed built-in) providers */
  providerLabel?: string
  thinking?: string
  /** BL-194: memory on for this chat (unset: the server didn't say) */
  memory?: boolean
  /** BL-194: lessons on for this chat (effective: off whenever memory is off) */
  experience?: boolean
}

export interface SettingsChange {
  now: SessionSettings
  /** the settings before this change (unset: first notice of the session view) */
  from?: SessionSettings
  /** fields that differ from `from` (all fields when there is no `from`) */
  changed: SettingsField[]
}

export const MODE_LABELS: Record<string, string> = { default: 'Ask', plan: 'Plan', acceptEdits: 'Accept edits', auto: 'Auto', fullAccess: 'Full access' }
const BUILTIN_LABELS: Record<string, string> = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', mock: 'Mock' }

/** `provider/model` → parts (model ids may contain `/`, e.g. OpenRouter's `vendor/model`). */
export function splitModel(id: string): { provider: string; model: string } {
  const i = id.indexOf('/')
  return i > 0 ? { provider: id.slice(0, i), model: id.slice(i + 1) } : { provider: '', model: id }
}

export function settingsFromEvent(e: { mode: string; model: string; providerLabel?: string; thinking?: string; memory?: boolean; experience?: boolean }): SessionSettings {
  const { provider, model } = splitModel(e.model)
  return {
    mode: e.mode,
    provider,
    model,
    ...(e.providerLabel ? { providerLabel: e.providerLabel } : {}),
    ...(e.thinking ? { thinking: e.thinking } : {}),
    ...(typeof e.memory === 'boolean' ? { memory: e.memory } : {}),
    ...(typeof e.experience === 'boolean' ? { experience: e.experience } : {}),
  }
}

/** BL-194: both sides know the switch and it differs */
const flipped = (a: boolean | undefined, b: boolean | undefined) => typeof a === 'boolean' && typeof b === 'boolean' && a !== b

const sameModel = (a: SessionSettings, b: SessionSettings) => a.provider === b.provider && a.model === b.model

export function changedFields(now: SessionSettings, from?: SessionSettings): SettingsField[] {
  if (!from) return ['mode', 'model', 'thinking']
  const out: SettingsField[] = []
  if (now.mode !== from.mode) out.push('mode')
  if (!sameModel(now, from)) out.push('model')
  if ((now.thinking ?? '') !== (from.thinking ?? '')) out.push('thinking')
  // BL-194: memory / lessons only when they changed (never on the first notice). Lessons going off (or back) together
  // with memory is said by the memory line alone.
  if (flipped(now.memory, from.memory)) out.push('memory')
  else if (flipped(now.experience, from.experience)) out.push('experience')
  return out
}

export const modeLabel = (m: string) => MODE_LABELS[m] ?? m

/** Who serves the model: the connection name, a readable built-in name, or a hint for a removed connection. */
export function providerName(s: Pick<SessionSettings, 'provider' | 'providerLabel'>): string {
  if (s.providerLabel) return s.providerLabel
  if (s.provider.startsWith('conn:')) return 'removed connection'
  return BUILTIN_LABELS[s.provider] ?? s.provider
}

export const modelLabel = (s: SessionSettings) => `${s.model} · ${providerName(s)}`
export const thinkingLabel = (t?: string) => (!t ? 'Default' : t === 'xhigh' ? 'Extra high' : t[0]!.toUpperCase() + t.slice(1))
/** BL-194: memory / lessons switch value */
export const onOffLabel = (on?: boolean) => (on === undefined ? '' : on ? 'On' : 'Off')

/**
 * Plain-text line (terminal clients, copy, screen readers). The first notice lists everything;
 * later ones only what changed, with the old value: `Model: a · Ollama → b · Ollama`.
 */
export function settingsText(c: SettingsChange): string {
  const parts: string[] = []
  const show = (f: SettingsField) => c.changed.includes(f)
  const arrow = (from: string | undefined, now: string) => (c.from && from !== undefined && from !== now ? `${from} → ${now}` : now)
  if (show('mode')) parts.push(`Mode: ${arrow(c.from && modeLabel(c.from.mode), modeLabel(c.now.mode))}`)
  if (show('model')) parts.push(`Model: ${arrow(c.from && modelLabel(c.from), modelLabel(c.now))}`)
  if (show('thinking') && (c.now.thinking || c.from)) parts.push(`Thinking: ${arrow(c.from && thinkingLabel(c.from.thinking), thinkingLabel(c.now.thinking))}`)
  if (show('memory') && typeof c.now.memory === 'boolean') parts.push(`Memory: ${arrow(c.from && onOffLabel(c.from.memory), onOffLabel(c.now.memory))}`)
  if (show('experience') && typeof c.now.experience === 'boolean') parts.push(`Lessons: ${arrow(c.from && onOffLabel(c.from.experience), onOffLabel(c.now.experience))}`)
  const line = parts.length ? parts.join(' · ') : `Settings unchanged · ${modeLabel(c.now.mode)} · ${modelLabel(c.now)}`
  return line
}

/**
 * Two notices in a row (nothing said in between) fold into one: the earlier `from`, the latest `now`.
 * The merged change can be empty (switched away and back): the reducer then drops the notice.
 */
export function mergeChange(prev: SettingsChange, next: SettingsChange): SettingsChange {
  const from = prev.from
  return { now: next.now, ...(from ? { from } : {}), changed: from ? changedFields(next.now, from) : changedFields(next.now) }
}

/** BL-148: two settings notices in a row always fold into one */
export const canMerge = (_prev: SettingsChange, _next: SettingsChange): boolean => true

