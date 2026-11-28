/**
 * BL-054b: vision relay wording. A text-only session model can have another model describe images first
 * (settings `vision.relay`). Pure, so it is unit-tested without React.
 */
import { t, tn } from '../i18n'
import { providerLabel, type PickerProvider } from './model-picker'
import { localDuration } from './duration'

/** "gpt-4o · OpenRouter" for "conn:or/gpt-4o"; the raw id when it has no provider part */
export function relayLabel(id: string, providers: Pick<PickerProvider, 'id' | 'label'>[] = []): string {
  const slash = id.indexOf('/')
  if (slash < 1) return id
  const pid = id.slice(0, slash)
  const model = id.slice(slash + 1)
  const p = providers.find((x) => x.id === pid)
  const prov = p ? providerLabel(p) : pid.startsWith('conn:') ? t('saved connection') : providerLabel({ id: pid })
  return `${model} · ${prov}`
}

export type ImageTone = 'seen' | 'relay' | 'text'

/** chip under an image strip: whether the session model sees the pictures, gets a description, or only paths */
export function imageChip(o: { toModel?: boolean; describedBy?: string; relay?: string; many?: boolean; tool?: boolean; label?: (id: string) => string }): { tone: ImageTone; text: string } | undefined {
  const label = o.label ?? ((id: string) => id)
  if (o.toModel === undefined && !o.describedBy) return undefined
  if (o.toModel) return { tone: 'seen', text: o.tool ? t('Sent to the model as an image') : o.many ? t('The model sees these images') : t('The model sees this image') }
  const by = o.describedBy ?? o.relay
  if (by) return { tone: 'relay', text: t('Text-only model · described by {model}', { model: label(by) }) }
  return { tone: 'text', text: o.many ? t('Text-only model · got the file paths') : t('Text-only model · got the file path') }
}

/** composer line ending: what happens to attached images on send */
export function attachFate(vision: boolean | undefined, relay?: string, label: (id: string) => string = (x) => x): string | undefined {
  if (vision === undefined) return undefined
  if (vision) return t('the model sees them')
  if (relay) return t('text-only model: {model} describes them first', { model: label(relay) })
  return t('text-only model: it gets the file paths, not the pictures')
}

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** transcript row for a vision.relay event: "Described shot.png with vision · Mock · 1.2k tokens · 0.8s" */
export function relaySummary(
  r: { model: string; described: string[]; failed: Array<{ name: string; error: string }>; cached: number; durationMs: number; tokens?: number; costUSD?: number },
  label: (id: string) => string = (x) => x,
): { tone: 'ok' | 'warn' | 'error'; title: string; meta: string; errors: string[] } {
  const fresh = r.described.length - r.cached
  const n = r.described.length
  const names = r.described.length === 2 ? t('{a} and {b}', { a: r.described[0]!, b: r.described[1]! }) : r.described.length === 1 ? r.described[0]! : tn(n, '{n} image', '{n} images')
  const errors = r.failed.map((f) => (f.name ? `${f.name}: ${f.error}` : f.error))
  if (!n) return { tone: 'error', title: r.failed.some((f) => !f.name) ? t('Vision relay unavailable') : r.failed.length === 1 ? t("Couldn't describe {name}", { name: r.failed[0]!.name }) : t("Couldn't describe {n} images", { n: r.failed.length }), meta: t('{model} · the model got file paths instead', { model: label(r.model) }), errors }
  const meta = [
    label(r.model),
    fresh > 0 && r.tokens !== undefined ? t('{n} tokens', { n: tokens(r.tokens) }) : '',
    r.costUSD ? `$${r.costUSD < 0.01 ? r.costUSD.toFixed(4) : r.costUSD.toFixed(2)}` : '',
    fresh > 0 && r.durationMs >= 100 ? localDuration(`${(r.durationMs / 1000).toFixed(1)}s`) : '',
    r.cached ? (r.cached === n ? t('from cache') : t('{n} from cache', { n: r.cached })) : '',
  ].filter(Boolean)
  return { tone: errors.length ? 'warn' : 'ok', title: t('Described {names} for the text-only model', { names }), meta: meta.join(' · '), errors }
}

/** same idea as core's `modelAcceptsImages` rules (kept small; the server decides for real) */
const LIKELY_VISION = [/claude/i, /(^|\/)(gpt-5|gpt-4o|gpt-4\.1|o3|o4)/i, /gemini/i, /-vl\b|vl-|vision|qvq|glm-4(\.\d+)?v|kimi.*vision|pixtral|llava/i]
export const likelyVision = (id: string) => !/deepseek/i.test(id) && LIKELY_VISION.some((re) => re.test(id))

export interface RelayOption {
  value: string
  label: string
  vision: boolean
}

/** select groups for the relay: Off, then each usable provider's models (likely-vision first); a stale choice stays listed */
export function relayGroups(providers: PickerProvider[], current?: string): Array<{ label: string; options: RelayOption[] }> {
  const groups: Array<{ label: string; options: RelayOption[] }> = [{ label: t('Relay'), options: [{ value: '', label: t('Off · text-only models get file paths'), vision: false }] }]
  let found = !current
  for (const p of providers) {
    if (!p.available || !p.models.length) continue
    const opts = p.models.map((m) => ({ value: `${p.id}/${m}`, label: likelyVision(`${p.id}/${m}`) ? t('{model} · sees images', { model: m }) : m, vision: likelyVision(`${p.id}/${m}`) }))
    opts.sort((a, b) => Number(b.vision) - Number(a.vision))
    if (opts.some((o) => o.value === current)) found = true
    groups.push({ label: providerLabel(p), options: opts })
  }
  if (!found && current) groups.push({ label: t('Saved'), options: [{ value: current, label: t('{model} (not available now)', { model: current }), vision: likelyVision(current) }] })
  return groups
}

/** status line under the relay select */
export function relayStatus(providers: PickerProvider[], relay?: string): { tone: 'off' | 'on' | 'warn'; text: string } {
  if (!relay) return { tone: 'off', text: t('Off. Text-only models get only the file path of each image.') }
  const usable = providers.some((p) => p.available && relay.startsWith(`${p.id}/`) && p.models.includes(relay.slice(p.id.length + 1)))
  if (!usable) return { tone: 'warn', text: t('{model} is not available right now (key or connection missing); images fall back to file paths.', { model: relay }) }
  if (!likelyVision(relay)) return { tone: 'warn', text: t('{model} may not see images. Pick a vision model if descriptions come back empty.', { model: relayLabel(relay, providers) }) }
  return { tone: 'on', text: t("Text-only models get {model}'s description of each image (cached per image).", { model: relayLabel(relay, providers) }) }
}
