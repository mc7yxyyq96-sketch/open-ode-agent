// BL-357m / BL-357o: 「换成 X 重来」 — which other model is offered when a bot's model does not answer. The one copy of
// the rule: the server puts the answer on the bot's health row (`switchTo`), so the app, the phone and `agent serve`
// show the same model without asking again. Another usable provider first (the app's default one before the rest, at
// its default model), else another model of the same provider; nothing when there is no other model to use. Pure.
import type { ModelChoicesResponse } from './protocol'

export interface ModelSwitch {
  provider: string
  model: string
  /** the model's display name (or id) */
  label: string
}

export function modelSwitchTarget(r: ModelChoicesResponse | undefined, cur: { provider?: string; model?: string }): ModelSwitch | undefined {
  const choices = (r?.choices ?? []).filter((c) => c.models.length)
  const curP = cur.provider ?? r?.defaultProvider
  const others = choices.filter((c) => c.provider !== curP).sort((a, b) => Number(b.provider === r?.defaultProvider) - Number(a.provider === r?.defaultProvider))
  const pick = (c: (typeof choices)[number], id: string) => ({ provider: c.provider, model: id, label: c.models.find((m) => m.id === id)?.name ?? id })
  const o = others[0]
  if (o) return pick(o, o.models.some((m) => m.id === o.defaultModel) ? o.defaultModel : o.models[0]!.id)
  const same = choices.find((c) => c.provider === curP)
  const curM = cur.model ?? same?.defaultModel
  const m = same && (same.defaultModel !== curM && same.models.some((x) => x.id === same.defaultModel) ? same.defaultModel : same.models.find((x) => x.id !== curM)?.id)
  return same && m ? pick(same, m) : undefined
}

/** BL-357p: 「其他模型…」 — every other usable model (the suggested one first, then by provider), labelled with the
 * provider so two "flash" models can be told apart; at most 24 */
export function modelSwitchChoices(r: ModelChoicesResponse | undefined, cur: { provider?: string; model?: string }): ModelSwitch[] {
  const choices = (r?.choices ?? []).filter((c) => c.models.length)
  const curP = cur.provider ?? r?.defaultProvider
  const curM = cur.model ?? choices.find((c) => c.provider === curP)?.defaultModel
  const all = choices.flatMap((c) => c.models.filter((m) => !(c.provider === curP && m.id === curM)).map((m) => ({ provider: c.provider, model: m.id, label: `${c.label ?? c.provider} · ${m.name ?? m.id}` })))
  const first = modelSwitchTarget(r, cur)
  const i = first ? all.findIndex((x) => x.provider === first.provider && x.model === first.model) : -1
  return (i > 0 ? [all[i]!, ...all.slice(0, i), ...all.slice(i + 1)] : all).slice(0, 24)
}
