/** Thinking ("reasoning effort") levels shown on the model chip. Values match `ThinkingLevel` in @ode/core. */
export type Thinking = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Display order (lowest effort first). */
export const THINKING_ORDER: Thinking[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * `label` is the segment / menu name, `short` the pill suffix, `description` the one-line tradeoff hint
 * shown under the effort control (feat/model-picker: 关闭 / 低 / 中 / 高 / 超高 / 极高).
 */
export const THINKING_INFO: Record<Thinking, { label: string; short: string; description: string }> = {
  off: { label: 'Off', short: 'Off', description: 'Answer directly; fastest and cheapest' },
  low: { label: 'Low', short: 'Low', description: 'Brief reasoning for routine edits' },
  medium: { label: 'Medium', short: 'Medium', description: 'Balanced speed and depth for most tasks' },
  high: { label: 'High', short: 'High', description: 'Think it through; good default for real work' },
  xhigh: { label: 'Extra high', short: 'Extra high', description: 'Extended reasoning for complex problems' },
  max: { label: 'Max', short: 'Max', description: 'Deepest reasoning for hard bugs and design; slowest' },
}

/** Menu id prefix used for thinking entries inside the model menu. */
export const THINK_PREFIX = 'think:'

/** Parse a menu id: `think:high` → 'high', `think:default` → null (provider default), anything else → undefined. */
export function parseThinkId(id: string): Thinking | null | undefined {
  if (!id.startsWith(THINK_PREFIX)) return undefined
  const v = id.slice(THINK_PREFIX.length)
  if (v === 'default') return null
  return v in THINKING_INFO ? (v as Thinking) : undefined
}

/**
 * Levels the chosen provider supports (from /api/config), in display order. With a model, that model's own
 * limits apply (BL-052b `modelThinking`: GLM-5 always thinks, Gemini 3 has low/high only, …).
 */
export function levelsFor(providers: { id: string; thinking?: string[]; modelThinking?: Record<string, string[]> }[], provider?: string, model?: string): Thinking[] {
  const p = providers.find((x) => x.id === provider)
  const list = (model && p?.modelThinking?.[model]) || p?.thinking
  return THINKING_ORDER.filter((l) => list?.includes(l))
}

/** The level the provider runs at when the app sends none, if the server knows it. */
export function defaultLevelFor(providers: { id: string; modelInfo?: Record<string, { thinkingDefault?: string }> }[], provider?: string, model?: string): Thinking | null {
  const d = model ? providers.find((x) => x.id === provider)?.modelInfo?.[model]?.thinkingDefault : undefined
  return d && (THINKING_ORDER as string[]).includes(d) ? (d as Thinking) : null
}

/**
 * The level a model really runs at (same rule as core `effectiveThinking`): a level it lacks moves to the
 * nearest one it has (ties go up); "off" on a model that always thinks shows as Default.
 */
export function effectiveLevel(levels: Thinking[], t: Thinking | null | undefined): Thinking | null {
  if (!t) return null
  if (levels.includes(t)) return t
  const on = levels.filter((l) => l !== 'off')
  if (t === 'off' || !on.length) return null
  const want = THINKING_ORDER.indexOf(t)
  return on.reduce((best, l) => {
    const d = Math.abs(THINKING_ORDER.indexOf(l) - want)
    const b = Math.abs(THINKING_ORDER.indexOf(best) - want)
    return d < b || (d === b && THINKING_ORDER.indexOf(l) > THINKING_ORDER.indexOf(best)) ? l : best
  })
}

/** Bars (0–5) for the little effort meter. */
export const thinkingBars = (t?: Thinking | null): number => (t ? THINKING_ORDER.indexOf(t) : 0)
