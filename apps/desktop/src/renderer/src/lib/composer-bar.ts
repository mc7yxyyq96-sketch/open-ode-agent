/**
 * Responsive composer bottom row (BL-102b + BL-composer-align/responsive).
 * Wide: labeled chips. Narrow (Today rail / small window): icon-only, then overflow
 * skill → no-remember → screen into the + menu — Codex-like, no clipping.
 */
import { textW } from './topbar'
import { t as tr } from '../i18n'

export type ComposerBarInput = {
  /** Inner width of `.composer-bar` (content box) in px; 0 = not measured yet (show everything). */
  width: number
  /** Mode chip label, e.g. "Accept edits". */
  mode: string
  /** Model chip text ('' shows "Choose model"). */
  model: string
  /** Thinking tag text ("High") or '' when there is no tag. */
  think: string
  /** Context ring label ("12%") or '' when there is no ring. */
  ring: string
  /** Token/cost readout or '' when there is none. */
  usage: string
  /** Queue/Steer buttons are shown (busy with a draft). */
  deliver: boolean
  /** BL-091b: sandbox chip label ("Sandboxed"), '' or absent = no chip. */
  sandbox?: string
  /** BL-082: memory chip label ("3 memories") */
  memory?: string
  /** BL-372: screen chip label */
  screen?: string
  /** BL-382b: skill chip label ("Skills") */
  skill?: string
  /** BL-246: no-remember / privacy chip present */
  noRemember?: boolean
  /** t189u: the mic button sits left of send */
  mic?: boolean
  /** t189u: the effort chip next to the model chip (its own popover) */
  effortChip?: boolean
}

export type ComposerBarPlan = {
  usage: boolean
  deliverKeys: boolean
  /** Mode / sandbox / memory / screen / skill chips are icon-only. */
  modeCompact: boolean
  thinkCompact: boolean
  /** Model name visible at all. */
  modelName: boolean
  /** Max width for the model name (px), null = its natural width (CSS cap 180px). */
  modelMax: number | null
  /** Show the skill chip on the bar (false → only via +). */
  showSkill: boolean
  /** Show the screen chip on the bar. */
  showScreen: boolean
  /** Show the memory chip on the bar (false → only via +). */
  showMemory: boolean
  /** Show the no-remember chip on the bar. */
  showNoRemember: boolean
  /** Context ring without the % label (hover still has details). */
  ringBare: boolean
}

export const BAR = {
  gap: 6,
  add: 30,
  send: 30,
  mic: 30,
  /** the effort chip's chevron + padding */
  effortChrome: 30,
  modeChrome: 62,
  modeCompact: 30,
  sandboxChrome: 40,
  sandboxCompact: 28,
  skillChrome: 48,
  skillCompact: 30,
  noRemember: 28,
  ringChrome: 34,
  ringBare: 22,
  usageChrome: 12,
  modelChrome: 56,
  thinkChrome: 34,
  thinkCompact: 26,
  deliverBtn: 36,
  deliverKeys: 26,
  modelMin: 48,
  modelCap: 180,
} as const

const nameW = (s: string) => Math.min(BAR.modelCap, textW(s || 'Choose model', 7.2))

function needed(i: ComposerBarInput, p: ComposerBarPlan, name: number) {
  const items: number[] = [BAR.add]
  if (i.mode) items.push(p.modeCompact ? BAR.modeCompact : BAR.modeChrome + textW(i.mode, 6.8))
  if (i.sandbox) items.push(p.modeCompact ? BAR.sandboxCompact : BAR.sandboxChrome + textW(i.sandbox, 6.6))
  if (i.memory && p.showMemory) items.push(p.modeCompact ? BAR.sandboxCompact : BAR.sandboxChrome + textW(i.memory, 6.6))
  if (i.screen && p.showScreen) items.push(p.modeCompact ? BAR.sandboxCompact : BAR.sandboxChrome + textW(i.screen, 6.6))
  if (i.skill && p.showSkill) items.push(p.modeCompact ? BAR.skillCompact : BAR.skillChrome + textW(i.skill, 6.6))
  if (i.noRemember && p.showNoRemember) items.push(BAR.noRemember)
  items.push(0) // spacer
  if (i.ring) items.push(p.ringBare ? BAR.ringBare : BAR.ringChrome + textW(i.ring, 6.2))
  if (i.usage && p.usage) items.push(BAR.usageChrome + textW(i.usage, 6))
  let model = BAR.modelChrome + (p.modelName ? name : -6)
  const think = i.think ? (p.thinkCompact ? BAR.thinkCompact : BAR.thinkChrome + textW(i.think, 6.4)) : 0
  if (i.effortChip) {
    items.push(model)
    // the joined effort chip: label or meter + chevron (a 1px overlap instead of a gap)
    if (i.think) items.push(BAR.effortChrome + think - BAR.thinkChrome - BAR.gap)
  } else items.push((model += think))
  if (i.mic) items.push(BAR.mic)
  if (i.deliver) items.push(2 * BAR.deliverBtn + textW('Queue', 6.8) + textW('Steer', 6.8) + 4 + (p.deliverKeys ? 2 * BAR.deliverKeys : 0))
  items.push(BAR.send)
  return items.reduce((s, x) => s + x, 0) + (items.length - 1) * BAR.gap
}

export function planComposerBar(i: ComposerBarInput): ComposerBarPlan {
  const plan: ComposerBarPlan = {
    usage: true,
    deliverKeys: true,
    modeCompact: false,
    thinkCompact: false,
    modelName: true,
    modelMax: null,
    // stay true when the chip is absent so tests/keys don't mark a phantom overflow
    showSkill: true,
    showScreen: true,
    showMemory: true,
    showNoRemember: true,
    ringBare: false,
  }
  if (!(i.width > 0)) return plan
  const full = nameW(i.model)
  const fits = () => needed(i, plan, full) <= i.width
  const steps: Array<() => void> = [
    () => (plan.usage = false),
    () => (plan.deliverKeys = false),
    // t246u (Codex-style 「model · level」 pill): the left-side chips fold to icons first, then the level label
    // becomes the meter (t189u folded the label first)
    () => (plan.modeCompact = true),
    () => (plan.ringBare = true),
    () => (plan.thinkCompact = true),
    () => {
      if (i.skill) plan.showSkill = false
    },
    () => {
      if (i.noRemember) plan.showNoRemember = false
    },
    () => {
      if (i.screen) plan.showScreen = false
    },
    () => {
      if (i.memory) plan.showMemory = false
    },
  ]
  for (const step of steps) {
    if (fits()) return plan
    step()
  }
  if (fits()) return plan
  const room = Math.floor(i.width - needed(i, plan, 0))
  if (room >= BAR.modelMin) plan.modelMax = Math.min(full, room)
  else plan.modelName = false
  return plan
}

/** Compact token count: 950, 3.3k, 1.2M. */
export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** Tooltip of the composer's token readout (BL-107b slice 5: translated). */
export function usageTitle(u: { inputTokens: number; cacheReadTokens: number; outputTokens: number }, opens: boolean): string {
  const base = tr('Input {input} (cached {cached}) · output {output}', {
    input: u.inputTokens.toLocaleString(),
    cached: u.cacheReadTokens.toLocaleString(),
    output: u.outputTokens.toLocaleString(),
  })
  return opens ? `${base} · ${tr('open the usage dashboard')}` : base
}

/** words that only tell variants apart inside a vendor's catalogue; the chip drops them when trailing */
const TAIL = /[-_ ](?:next|vision|vl|instruct|preview|latest|chat|exp(?:erimental)?|\d{8}|\d{4}-\d{2}-\d{2}|\d{4})$/i

/**
 * t189u: a short display name for the composer chip: no vendor prefix (`qwen/…`), no trailing variant words or
 * dates ("Qwen3.8-Flash-Next-Vision" → "Qwen3.8 Flash"); display names keep their spaces, ids written with capitals
 * turn their hyphens into spaces. Never empty.
 */
export function shortModelName(name: string): string {
  let s = name.trim().split('/').pop() || name
  for (let i = 0; i < 4 && TAIL.test(s) && s.replace(TAIL, '').length >= 3; i++) s = s.replace(TAIL, '')
  if (/[A-Z]/.test(s) && !/\s/.test(s)) s = s.replace(/[-_]+/g, ' ')
  return s || name
}
