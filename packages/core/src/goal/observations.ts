import type { AgentEvent } from '../events'

export const GOAL_VERDICT_TOOL = 'GoalVerdict'

export interface Observation {
  toolCallId: string
  name: string
  output: string
}

/** Match the whole line: quoting "pass" from "tests did not pass" must not count. */
export function matchesObservation(observation: Observation, quote: string): boolean {
  if (!quote || !observation.output.includes(quote)) return false
  if (observation.output === quote) return true
  return observation.output.split('\n').some((line) =>
    line.trim() === quote || (observation.name === 'Read' && line.replace(/^\s*\d+\t/, '').trim() === quote),
  )
}

// Keep a bounded set of *this verify turn's* completed inspections. A write, another
// agent's report or the verdict itself isn't verification. Do not persist raw output
// a second time; only the matched tool's identity goes into the goal record.
const inspections = new Set([
  'Read', 'Grep', 'Glob', 'Bash', 'Diagnostics', 'FindReferences', 'GoToDefinition',
  'TypeInfo', 'Symbols', 'CodeOutline', 'CodeSymbol', 'CodeImpact', 'CodeCalls', 'RepoMap',
])

export function verificationLog() {
  const observations: Observation[] = []
  let previousSteps = 0
  let atVerdict: Observation[] = []
  const background = new Set<string>()
  function observe(e: AgentEvent) {
    if (e.type === 'step.start') previousSteps = observations.length
    if (e.type === 'tool.call' && !e.agent && e.name === 'Bash' && (e.input as { run_in_background?: boolean } | null)?.run_in_background) {
      background.add(e.toolCallId)
    }
    if (e.type !== 'tool.result' || e.agent || e.isError) return
    if (e.name === GOAL_VERDICT_TOOL) {
      // Parallel or batched calls in the same model step cannot yet have informed this verdict.
      atVerdict = observations.slice(0, previousSteps)
      return
    }
    if (!inspections.has(e.name) && !e.name.startsWith('mcp__')) return
    if (e.name === 'Bash' && (background.has(e.toolCallId) || e.output.startsWith('Still running after '))) return
    // Only keep complete lines at the truncation boundary.
    const start = e.output.length > 32_000 ? e.output.indexOf('\n', e.output.length - 32_000) : 0
    if (start === -1) return
    const output = e.output.slice(start).trim()
    if (!output) return
    observations.push({ toolCallId: e.toolCallId, name: e.name, output })
    if (observations.length > 64) {
      observations.shift()
      previousSteps = Math.max(0, previousSteps - 1)
    }
  }
  return { observe, atVerdict: () => atVerdict }
}
