/**
 * BL-104: segments for the transcript's settings-change row. Uses the live provider list so a
 * connection renamed later shows its current name, and a deleted one says so. Pure (unit-tested).
 */
import { modeLabel, onOffLabel, providerName, thinkingLabel, type SessionSettings, type SettingsChange, type SettingsField } from '@ode/client'
import { providerLabel, type PickerProvider } from './model-picker'
import { t } from '../i18n'

export interface NoticeSegment {
  field: SettingsField
  key: string
  value: string
  /** muted suffix after the value (the connection / provider name) */
  sub?: string
  /** the old value when this field changed */
  from?: string
  fromSub?: string
  /** connection tint for the model dot */
  tint?: string
  /** mode id, for the mode colour/icon */
  mode?: string
  /** BL-194: memory / lessons now on (true) or off (false) */
  on?: boolean
}

/** Provider name, preferring the live config (current connection name) over the name in the event. */
export function liveProviderName(s: SessionSettings, providers: Pick<PickerProvider, 'id' | 'label'>[]): string {
  const p = providers.find((x) => x.id === s.provider)
  if (p) return providerLabel(p)
  const n = providerName(s)
  return n === 'removed connection' ? t('removed connection') : n
}

export function noticeSegments(c: SettingsChange, providers: PickerProvider[]): NoticeSegment[] {
  const out: NoticeSegment[] = []
  const was = (f: SettingsField) => (c.from && c.changed.includes(f) ? c.from : undefined)
  if (c.changed.includes('mode')) {
    const f = was('mode')
    out.push({ field: 'mode', key: t('Mode'), value: t(modeLabel(c.now.mode)), mode: c.now.mode, ...(f ? { from: t(modeLabel(f.mode)) } : {}) })
  }
  if (c.changed.includes('model')) {
    const f = was('model')
    const tint = providers.find((p) => p.id === c.now.provider)?.connection?.tint
    const sub = liveProviderName(c.now, providers)
    const fromSub = f ? liveProviderName(f, providers) : undefined
    out.push({
      field: 'model',
      key: t('Model'),
      value: c.now.model,
      sub,
      ...(tint ? { tint } : {}),
      ...(f ? { from: f.model, ...(fromSub !== sub ? { fromSub } : {}) } : {}),
    })
  }
  if (c.changed.includes('thinking') && (c.now.thinking || c.from)) {
    const f = was('thinking')
    out.push({ field: 'thinking', key: t('Thinking'), value: t(thinkingLabel(c.now.thinking)), ...(f ? { from: t(thinkingLabel(f.thinking)) } : {}) })
  }
  // BL-194: memory / lessons for this chat (only ever a change: "Memory: On → Off")
  for (const field of ['memory', 'experience'] as const) {
    const now = c.now[field]
    if (!c.changed.includes(field) || typeof now !== 'boolean') continue
    const f = was(field)?.[field]
    out.push({ field, key: t(field === 'memory' ? 'Memory' : 'Lessons'), value: t(onOffLabel(now)), on: now, ...(typeof f === 'boolean' ? { from: t(onOffLabel(f)) } : {}) })
  }
  return out
}

/** One line for aria-label / tooltip / copy, with live names. */
export function noticeLabel(segs: NoticeSegment[]): string {
  return segs
    .map((s) => {
      const now = s.sub ? `${s.value} · ${s.sub}` : s.value
      const from = s.from === undefined ? undefined : s.fromSub ? `${s.from} · ${s.fromSub}` : s.from
      return `${s.key}: ${from !== undefined ? `${from} → ` : ''}${now}`
    })
    .join(' · ')
}

/** The settings the session view starts from (seeded on open so the first change shows only the delta). */
export function seedSettings(d: { mode: string; meta: { model: string; thinking?: string }; memory?: boolean; experience?: boolean }, providers: PickerProvider[]): SessionSettings {
  const i = d.meta.model.indexOf('/')
  const provider = i > 0 ? d.meta.model.slice(0, i) : ''
  const model = i > 0 ? d.meta.model.slice(i + 1) : d.meta.model
  const p = providers.find((x) => x.id === provider)
  return {
    mode: d.mode,
    provider,
    model,
    ...(p?.label ? { providerLabel: p.label } : {}),
    ...(d.meta.thinking ? { thinking: d.meta.thinking } : {}),
    // BL-194: so the first memory / lessons change after opening shows as a change
    ...(typeof d.memory === 'boolean' ? { memory: d.memory } : {}),
    ...(typeof d.experience === 'boolean' ? { experience: typeof d.memory === 'boolean' && !d.memory ? false : d.experience } : {}),
  }
}
