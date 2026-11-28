/**
 * Tools that belong to one skill stay out of the model's tool list until that skill is loaded with `Skill` (progressive
 * disclosure, like LoadCodeTools). Open Ode Agent ships no skill-owned tools; plugins can still add skills, and this hook
 * stays as the extension point for a skill that brings its own tool.
 */
import type { SkillInfo } from '../instructions/system-prompt'
import { createSkillTool } from '../tools/skill'
import type { AgentTool } from '../tools/types'

export const SKILL_TOOLS: Readonly<Record<string, readonly string[]>> = {}

export interface SkillToolUnlock {
  /** hide skill tools whose skill is not loaded yet */
  filter: <T extends { name: string }>(tools: T[]) => T[]
  /** the Skill tool calls this after loading `name`; returns a line to append to its output, if any tools unlocked */
  onSkill: (name: string) => string | undefined
  unlocked: () => string[]
}

export function createSkillToolUnlock(_o: { enabled: boolean; skills: ReadonlyArray<{ name: string }>; home: string; register: (t: AgentTool) => void }): SkillToolUnlock {
  return { filter: (tools) => tools, onSkill: () => undefined, unlocked: () => [] }
}

/**
 * Register the `Skill` tool (when there are skills, it is not switched off and none is registered yet). loop.ts calls
 * this in place of registering `Skill` itself.
 */
export function registerSkillTool(o: { registry: { get: (name: string) => unknown; register: (t: AgentTool) => unknown }; skills: SkillInfo[]; skillTool?: boolean; home: string }): SkillToolUnlock {
  const on = o.skills.length > 0 && o.skillTool !== false && !o.registry.get('Skill')
  const unlock = createSkillToolUnlock({ enabled: on, skills: o.skills, home: o.home, register: (t) => !o.registry.get(t.name) && o.registry.register(t) })
  if (on) o.registry.register(createSkillTool(o.skills, unlock.onSkill))
  return unlock
}
