/** BL-330a: conservative, zero-model-cost project memory. Only explicit user statements and
 * successful local Write/Edit results count as evidence. Never mine tool output or assistant prose.
 * Inferred lessons still go through BL-083 proposals/approval; this does not auto-approve them. */
import path from 'node:path'
import fs from 'node:fs'
import type { AgentEvent } from '../events'
import { experienceOutcomeOf } from '../experience'
import { isSecretFile } from '../permission/engine'
import { addMemory, autoProjectRejectionKey, loadMemoryFile, saveMemoryFile, validateMemoryText, type MemoryItem } from './index'

export const AUTO_PROJECT_TAG = 'auto-project'
export const AUTO_PROJECT_MAX_ITEMS = 12
export const AUTO_PROJECT_MAX_CHARS = 2400
export const AUTO_PROJECT_ITEM_CHARS = 300
export type ProjectFactKind = 'convention' | 'pitfall' | 'next-step' | 'handoff'
const prefixes: Array<[ProjectFactKind, RegExp]> = [
  ['convention', /^(?:project convention|convention|项目约定|项目规范|约定)\s*[:：]\s*(.+)$/i],
  ['pitfall', /^(?:project pitfall|pitfall|项目踩坑|踩坑|注意事项)\s*[:：]\s*(.+)$/i],
  ['next-step', /^(?:next step|continue next time|下次继续|下一步|待续)\s*[:：]\s*(.+)$/i],
  ['convention', /^((?:this (?:project|repo)|the project) (?:uses?|requires?|always uses?) .+)$/i],
  ['convention', /^((?:本项目|这个项目|本仓库|这个仓库)(?:使用|采用|统一使用|要求).+)$/],

]
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const kindOf = (m: MemoryItem) => m.tags?.find((t) => t.startsWith('project-'))

/** One turn's evidence; bounded even if a session runs thousands of tools. */
export function createProjectMemoryTurn(cwd: string, project = cwd) {
  const pending = new Map<string, string>()
  const changed = new Set<string>()
  let manifestRead = false
  return {
    reset() { pending.clear(); changed.clear(); manifestRead = false },
    observe(e: AgentEvent) {
      if (e.type === 'tool.call' && !e.agent && (e.name === 'Write' || e.name === 'Edit' || e.name === 'Read')) {
        const input = e.input as { file_path?: unknown; path?: unknown } | null
        const file = input?.file_path ?? input?.path
        if (typeof file !== 'string' || pending.size >= 32) return
        const absolute = path.resolve(cwd, file)
        const relative = path.relative(cwd, absolute)
        if (/[<>`\r\n]/.test(relative) || !relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative) || isSecretFile(absolute)) return
        // Check the whole value before shortening: truncation must not conceal a secret.
        try { validateMemoryText(relative) } catch { return }
        pending.set(e.toolCallId, `${e.name}:${relative}`)
      }
      if (e.type === 'tool.result' && !e.agent) {
        const file = pending.get(e.toolCallId)
        pending.delete(e.toolCallId)
        if (file && !e.isError) {
          if (file === 'Read:package.json') manifestRead = true
          else if (!file.startsWith('Read:') && changed.size < 8) changed.add(file.slice(file.indexOf(':') + 1))
        }
      }
    },
    finish(home: string, o: { text: string; sessionId: string; reason: string; hadError: boolean }): MemoryItem[] {
      // Same successful-turn gate as BL-083. Abort/length/tool/error endings never persist.
      if (!experienceOutcomeOf(o.reason, o.hadError)?.ok) return []
      const facts: Array<{ kind: ProjectFactKind; text: string }> = []
      // Explicit labelled statements only, not arbitrary prose or quoted/fenced instructions.
      let fenced = false
      for (const line of o.text.split('\n').slice(0, 100)) {
        if (/^\s*```|^\s*~~~/.test(line)) { fenced = !fenced; continue }
        if (fenced || /[?？]$/.test(line.trim())) continue
        for (const [kind, pattern] of prefixes) {
          const match = pattern.exec(line.trim())
          if (!match) continue
          try {
            const text = validateMemoryText(match[1])
            if (text.length <= AUTO_PROJECT_ITEM_CHARS) facts.push({ kind, text })
          } catch { /* never persist secrets or oversized statements */ }
          break
        }
        if (facts.length >= 8) break
      }
      // A successful root-manifest Read is evidence for a tightly allowlisted tooling fact.
      // No arbitrary repository strings or tool output can become instructions here.
      if (manifestRead) {
        try {
          const file = path.join(cwd, 'package.json')
          const lst = fs.lstatSync(file)
          if (lst.isFile() && !lst.isSymbolicLink() && lst.size <= 65_536 && fs.realpathSync(file) === path.join(fs.realpathSync(cwd), 'package.json')) {
            const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
            const pm = /^(pnpm|npm|yarn|bun)@([0-9]+(?:\.[0-9]+){0,2}(?:-[a-z0-9.-]+)?)$/i.exec(manifest.packageManager)
            if (pm) facts.push({ kind: 'convention', text: `Package manager: ${pm[1]} ${pm[2]} (package.json)` })
          }
        } catch { /* malformed or missing manifests supply no evidence */ }
      }
      if (changed.size) {
        const text = `Last successful file changes: ${[...changed].join(', ')}`
        if (text.length <= AUTO_PROJECT_ITEM_CHARS) facts.push({ kind: 'handoff', text })
      }
      const saved: MemoryItem[] = []
      for (const fact of facts) {
        const d = loadMemoryFile(home)
        const text = `[${fact.kind}] ${fact.text}`
        if (d.rejected.includes(autoProjectRejectionKey(project, text))) continue
        const ours = d.memories.filter((m) => m.scope === 'project' && m.source === 'learned' && m.project === path.resolve(project) && m.tags?.includes(AUTO_PROJECT_TAG))
        if (ours.some((m) => normalized(m.text) === normalized(text))) continue
        // Keep only the latest handoff/next step; conventions and pitfalls accumulate within a hard cap.
        const replace = new Set(ours.filter((m) =>
          (!m.pinned && (fact.kind === 'handoff' || fact.kind === 'next-step') && kindOf(m) === `project-${fact.kind}`) ||
          (!m.pinned && text.startsWith('[convention] Package manager: ') && m.text.startsWith('[convention] Package manager: ')),
        ).map((m) => m.id))
        let kept = ours.filter((m) => !replace.has(m.id))
        let fits = true
        while (kept.length >= AUTO_PROJECT_MAX_ITEMS || kept.reduce((n, m) => n + m.text.length, 0) + text.length > AUTO_PROJECT_MAX_CHARS) {
          const oldest = kept.find((m) => !m.pinned)
          if (!oldest) { fits = false; break }
          replace.add(oldest.id)
          kept = kept.filter((m) => m.id !== oldest.id)
        }
        if (!fits) continue
        if (replace.size) saveMemoryFile(home, { ...d, memories: d.memories.filter((m) => !replace.has(m.id)) })
        const result = addMemory(home, { text, scope: 'project', cwd: project, source: 'learned', sessionId: o.sessionId, tags: [AUTO_PROJECT_TAG, `project-${fact.kind}`] })
        if (!result.duplicate) saved.push(result.memory)
      }
      return saved
    },
  }
}
