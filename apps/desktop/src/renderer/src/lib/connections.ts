// BL-050a: pure helpers for the Connections page (no React, no DOM).
import type { ConnectionSummary, ConnectionTestResponse } from '@ode/server'
import { t, tn } from '../i18n'
import { isValidModelId, PROVIDER_PRESETS, PROTOCOL_LABELS, presetById, type ProviderPreset } from '../../../../../../packages/core/src/provider/presets'

export { PROVIDER_PRESETS, PROTOCOL_LABELS, presetById, type ProviderPreset }

export type Tone = 'ok' | 'warn' | 'off' | 'info'

/** The status pill / dot of a connection. */
export function connStatus(c: ConnectionSummary): { tone: Tone; label: string; detail: string } {
  if (!c.enabled) return { tone: 'off', label: t('Off'), detail: t('Turned off; sessions won’t use it') }
  if (c.key === 'missing') return { tone: 'warn', label: t('Needs key'), detail: t('Add a key') }
  const on = c.models.filter((m) => m.enabled).length
  if (!on) return { tone: 'warn', label: t('No models'), detail: t('Turn on at least one model') }
  if (c.usable) return { tone: 'ok', label: t('Ready'), detail: tn(on, '{n} model in the picker', '{n} models in the picker') }
  return { tone: 'info', label: t('Saved'), detail: t('Saved; not in the model picker yet') }
}

/** Where the key comes from, in words. */
export function keyLine(c: ConnectionSummary, weak = false): string {
  switch (c.key) {
    case 'stored':
      return `${weak ? t('Stored on this machine (no keyring)') : t('Stored in the OS keychain')} ${c.keyHint ?? ''}`.trim()
    case 'env':
      // never the variable's name (t186u): only that it comes from the environment
      return t('From an environment variable')
    case 'none':
      return t('Not needed for a local server')
    default:
      return t('No key yet.')
  }
}

export function filterPresets(q: string, list: ProviderPreset[] = PROVIDER_PRESETS): ProviderPreset[] {
  const s = q.trim().toLowerCase()
  if (!s) return list
  return list.filter((p) => `${p.label} ${p.id} ${p.blurb} ${t(p.blurb)} ${PROTOCOL_LABELS[p.protocol]}${p.local ? ' local offline' : ''}`.toLowerCase().includes(s))
}

/** Providers a Chinese-speaking user most likely has a key for go first in zh-CN (BL-107a). */
export const ZH_FIRST = ['deepseek', 'qwen', 'glm', 'kimi', 'minimax'] as const

/** Gallery order for the UI language: zh-CN lifts the domestic providers to the top; English keeps the catalogue order. */
export function orderPresets(list: ProviderPreset[], locale: string): ProviderPreset[] {
  if (locale !== 'zh-CN') return list
  const rank = (p: ProviderPreset) => {
    const i = (ZH_FIRST as readonly string[]).indexOf(p.id)
    return i < 0 ? ZH_FIRST.length : i
  }
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p)
}

/** Gallery grouping: hosted vendors first, then local servers, custom last. */
export function presetGroups(list: ProviderPreset[]): Array<{ id: string; label: string; presets: ProviderPreset[] }> {
  const groups = [
    { id: 'hosted', label: 'Hosted', presets: list.filter((p) => !p.local && p.id !== 'custom') },
    { id: 'local', label: 'On this machine', presets: list.filter((p) => p.local) },
    { id: 'custom', label: 'Other', presets: list.filter((p) => p.id === 'custom') },
  ]
  return groups.filter((g) => g.presets.length)
}

/** BL-273c: what a failed (or empty) test or refresh says, in the UI language. `check` = worth offering the health check. */
export function testNote(r: ConnectionTestResponse): { ok: boolean; text: string; warn?: boolean } {
  const k = r.kind
  if (!r.ok) {
    const text =
      k === 'html'
        ? t('This address answered with a web page, not an API. The API is usually at the same address plus /v1.')
        : k === 'not-json'
          ? t('The answer was not a model list (not JSON). Check the base URL and the protocol.')
          : k === 'not-found'
            ? t('No model list at this address. Check the base URL (many relays need /v1 at the end).')
            : k === 'auth'
              ? t('The key was rejected. Check that it is a key for this service and has not expired.')
              : (r.error ?? t('failed'))
    return { ok: false, text }
  }
  const n = r.models.length
  if (k === 'empty' || n === 0) return { ok: true, warn: true, text: t('Connected in {ms} ms, but the service lists no models. Turn models on for this key at the service, or add model ids by hand.', { ms: r.latencyMs }) }
  return { ok: true, text: tn(n, 'Connected in {ms} ms · {n} model listed', 'Connected in {ms} ms · {n} models listed', { ms: r.latencyMs }) }
}

export function refreshNote(r: ConnectionTestResponse): string {
  if (!r.ok) return t('Couldn’t refresh: {error}', { error: r.error ?? t('failed') })
  if (!r.models.length) return t('The service listed no models, so nothing changed.')
  const a = r.added?.length ?? 0
  if (!a) return t('Models are up to date ({n} listed)', { n: r.models.length })
  return a <= 3 ? tn(a, '{n} new model found: {ids}. New ones start turned off.', '{n} new models found: {ids}. New ones start turned off.', { ids: r.added!.join(', ') }) : t('{n} new models found. New ones start turned off.', { n: a })
}

export function filterModels(models: ConnectionSummary['models'], q: string) {
  const s = q.trim().toLowerCase()
  return s ? models.filter((m) => m.id.toLowerCase().includes(s)) : models
}

export function toggleModel(models: ConnectionSummary['models'], id: string, enabled?: boolean) {
  return models.map((m) => (m.id === id ? { ...m, enabled: enabled ?? !m.enabled } : m))
}

/** Turn every (filtered) model on or off. */
export function setAll(models: ConnectionSummary['models'], ids: string[], enabled: boolean) {
  const set = new Set(ids)
  return models.map((m) => (set.has(m.id) ? { ...m, enabled } : m))
}

/** Validate a hand-typed model id; returns an error message or the new list. */
export function addModelId(models: ConnectionSummary['models'], raw: string): { error: string } | { models: ConnectionSummary['models'] } {
  const id = raw.trim()
  if (!id) return { error: 'Type a model id' }
  if (!isValidModelId(id)) return { error: 'Letters, digits and . : / @ + - _ only' }
  if (models.some((m) => m.id === id)) return { error: `${id} is already listed` }
  return { models: [...models, { id, enabled: true }] }
}

export function modelCount(c: ConnectionSummary): string {
  const on = c.models.filter((m) => m.enabled).length
  return on === c.models.length ? `${on}` : `${on}/${c.models.length}`
}

/** Two-letter monogram for a preset or connection name. */
export function connMonogram(name: string): string {
  const words = name.replace(/\(.*?\)/g, '').trim().split(/[\s-]+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  const w = words[0] ?? '?'
  return (w.slice(0, 1).toUpperCase() + (w.slice(1, 2) || '')).replace(/^(.)(.)$/, (_, a, b) => a + b.toLowerCase())
}

/** Is a typed key plausible? (whitespace inside usually means a copy/paste mistake) */
export function keyProblem(raw: string): string | undefined {
  const k = raw.trim()
  if (!k) return t('Paste a key first')
  if (/\s/.test(k)) return t('The key has spaces in it; copy it again')
  if (k.length < 8) return t('That looks too short for an API key')
  return undefined
}

/** Custom connection draft: the base URL error to show inline, or undefined when it can be created. */
export function customURLError(raw: string): string | undefined {
  const s = raw.trim()
  if (!s) return 'Enter the base URL of your endpoint, e.g. https://relay.example.com/v1'
  if (!/^https?:\/\//i.test(s)) return 'The base URL must start with http:// or https://'
  try {
    const u = new URL(s.replace(/\/+$/, ''))
    if (u.username || u.password) return 'Remove the user name and password from the URL; paste the key below instead'
  } catch {
    return 'This doesn’t look like a valid URL'
  }
  return undefined
}

/** The Connections page line when the saved key file could not be read and was kept under a new name (file name only). */
export function keyFileSetAsideNote(vault: { setAside?: string } | undefined): string | undefined {
  const f = vault?.setAside?.split(/[\\/]/).pop()
  if (!f) return undefined
  return t('The saved keys file could not be read. It was kept as {file} in the app’s data folder; enter your keys again.', { file: f })
}
