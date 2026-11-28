import fs from 'node:fs'
import path from 'node:path'
import matter from 'gray-matter'
import { z } from 'zod'
import type { SkillInfo } from '../instructions/system-prompt'
import { defineTool, truncate, type AgentTool } from './types'

/** List the other files in a skill folder (relative paths), so the model can Read them if the body refers to them. */
function skillFiles(dir: string, max = 40): string[] {
  const out: string[] = []
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= max || e.name.startsWith('.') || e.name === 'node_modules') continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) depth < 3 && walk(p, depth + 1)
      else if (p !== path.join(dir, 'SKILL.md')) out.push(path.relative(dir, p))
    }
  }
  walk(dir, 0)
  return out
}

/**
 * `Skill` tool: progressive disclosure for SKILL.md skills. The system prompt lists only names and
 * descriptions; the model calls Skill(name) to load the full instructions when a task needs them.
 */
export function createSkillTool(skills: SkillInfo[], onLoad?: (name: string) => string | undefined): AgentTool<{ name: string }> {
  const byName = new Map(skills.map((s) => [s.name, s]))
  return defineTool({
    name: 'Skill',
    description:
      'Load the full instructions of a skill listed in <skills> in the system prompt. Call it with the exact skill name before starting a task the skill covers, then follow the returned instructions.',
    inputSchema: z.object({ name: z.string().describe('exact skill name from the <skills> list') }),
    kind: 'read',
    subject: (i) => ({ tool: 'Skill', kind: 'read', paths: byName.get(i.name) ? [byName.get(i.name)!.path] : [] }),
    async execute({ name }) {
      const s = byName.get(name) ?? [...byName.values()].find((x) => x.name.toLowerCase() === name.trim().toLowerCase())
      if (!s) {
        const close = skills.filter((x) => x.name.includes(name) || name.includes(x.name)).map((x) => x.name)
        return { output: `Unknown skill "${name}".${close.length ? ` Did you mean: ${close.slice(0, 5).join(', ')}?` : ''}`, isError: true }
      }
      const { content } = matter(fs.readFileSync(s.path, 'utf8'))
      const dir = path.dirname(s.path)
      const files = skillFiles(dir)
      const extra = onLoad?.(s.name) // DR-c: unlock the skill's own tools (engine/defer-skill-tools.ts)
      return {
        output: truncate(
          `<skill name="${s.name}" dir="${dir}">\n${content.trim()}\n</skill>` +
            (files.length ? `\n\nFiles in this skill (Read them by absolute path under ${dir} when the instructions refer to them):\n${files.map((f) => `- ${f}`).join('\n')}` : '') +
            (extra ? `\n\n${extra}` : ''),
        ),
      }
    },
  })
}
