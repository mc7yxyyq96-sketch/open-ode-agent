/** BL-382b: composer "use this skill" chip helpers (pure; tested in skill-chip.test.ts) */
import { skillPrompt } from './picker'

export type SkillChipItem = { name: string; description: string }

export type SkillChip = {
  count: number
  /** short label on the chip */
  label: string
  title: string
}

/** Hide the chip when the session has no skills to offer. */
export function skillChipOf(skills: SkillChipItem[] | undefined | null): SkillChip | undefined {
  const n = skills?.length ?? 0
  if (!n) return undefined
  return {
    count: n,
    label: n === 1 ? 'Skill' : 'Skills',
    title:
      n === 1
        ? 'Use this skill for the next message. Click to pick it (or type /name in the box).'
        : 'Use a skill for the next message. Click to pick one (or type /name in the box).',
  }
}

export function skillMenuItems(skills: SkillChipItem[]): Array<{ id: string; label: string; description: string }> {
  return skills.map((s) => ({ id: s.name, label: s.name, description: s.description }))
}

/**
 * What happens when the user picks a skill from the chip.
 * - empty / slash draft → put `/name ` in the box so they can add a task
 * - other draft text → send "Use the name skill: …" (draft becomes the task)
 */
export function applySkillPick(draft: string, name: string): { kind: 'send'; text: string } | { kind: 'draft'; text: string } {
  const t = draft.trim()
  if (!t || t.startsWith('/')) return { kind: 'draft', text: `/${name} ` }
  return { kind: 'send', text: skillPrompt(name, t) }
}
