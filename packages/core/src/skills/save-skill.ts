/**
 * BL-358: SaveSkill — a bot (or any host that registers it) writes a reusable SKILL.md how-to into the skills library.
 * Default destination is the user library (`~/.ode/skills`) so every chat and bot can load it; `mine: true` puts it in
 * the current folder's `.ode/skills` instead. Clean-room: uses createSkill, never writes under `.claude`.
 */
import os from 'node:os'
import { z } from 'zod'
import { defineTool, type AgentTool } from '../tools/types'
import { createSkill, SKILL_NAME_RE } from './library'
import { SkillLibraryError } from './builtin-sync'

export const SAVE_SKILL_TOOL = 'SaveSkill'

export interface SaveSkillOptions {
  cwd: string
  home?: string
  /** called after a skill folder is written (host may rebuild the session so Skill sees it) */
  onSaved?: (info: { name: string; dir: string; scope: 'user' | 'project' }) => void | Promise<void>
}

/** one tool: author a skill the Skill tool can load later */
export function createSaveSkillTool(o: SaveSkillOptions): AgentTool {
  return defineTool({
    name: SAVE_SKILL_TOOL,
    kind: 'edit',
    description:
      'Save a reusable how-to as a skill (SKILL.md). Use after you invent a process worth repeating. Name: lowercase letters, digits and dashes. Default place: the user skills library (every chat/bot can load it). Pass mine:true to keep it only in this folder. The owner can turn a skill off for you on your Skills tab.',
    inputSchema: z.object({
      name: z.string().describe('skill name, e.g. weekly-report (lowercase, digits, dashes)'),
      description: z.string().describe('one line: what it does and when to use it (shown in the skills list)'),
      body: z.string().describe('the full instructions (markdown); keep under 20k characters'),
      mine: z.boolean().optional().describe('true = only this folder; default false = user library'),
    }),
    subject: () => ({ tool: SAVE_SKILL_TOOL, kind: 'edit', paths: [] }),
    async execute(i) {
      const name = String(i.name ?? '')
        .trim()
        .toLowerCase()
      if (!SKILL_NAME_RE.test(name)) {
        return { output: 'A skill name is lowercase letters, digits and dashes (max 64), starting with a letter or digit.', isError: true }
      }
      const scope: 'user' | 'project' = i.mine === true ? 'project' : 'user'
      const home = o.home ?? os.homedir()
      try {
        const r = createSkill({ scope, name, description: String(i.description ?? ''), body: String(i.body ?? ''), cwd: o.cwd, home })
        await o.onSaved?.({ name, dir: r.dir, scope })
        const where = scope === 'user' ? 'your user skills library (~/.ode/skills)' : `this folder (.ode/skills/${name})`
        return {
          output: `Skill "${name}" saved in ${where} (${r.path}). Load it with Skill("${name}") on your next turn (or Read the SKILL.md now). The owner can turn it off for you on your Skills tab.`,
        }
      } catch (e: any) {
        return { output: e?.message ? String(e.message) : String(e), isError: true }
      }
    },
  })
}

/** drop skills whose names are in the per-bot off list (empty / unset = all on) */
export function skillsWithoutOff<T extends { name: string }>(skills: T[], off: string[] | undefined): T[] {
  if (!off?.length) return skills
  const skip = new Set(off)
  return skills.filter((s) => !skip.has(s.name))
}

/** clean a list of skill names for storage (unique, valid, sorted) */
export function cleanSkillOffList(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new SkillLibraryError('off must be a list of skill names')
  const out: string[] = []
  for (const x of raw) {
    if (typeof x !== 'string') throw new SkillLibraryError('each off entry must be a skill name')
    const n = x.trim()
    if (!n) continue
    if (!/^[a-z0-9][a-z0-9:_-]{0,80}$/i.test(n)) throw new SkillLibraryError(`bad skill name "${n}"`)
    if (!out.includes(n)) out.push(n)
  }
  return out.sort()
}
