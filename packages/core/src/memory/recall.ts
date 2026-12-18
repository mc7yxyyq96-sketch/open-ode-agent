/**
 * `Recall` — search the user's long-term memories by words or tag, so the prompt only needs the pinned and
 * most useful ones. Ranking: matched query tokens weighted by rarity (idf), tag hits, pinned and use count as small
 * boosts. Read-only, no approval; each returned memory gets a use counted.
 */
import { z } from 'zod'
import { defineTool, type AgentTool } from '../tools/types'
import { loadMemoryFile, memoriesFor, RECALL_TOOL, saveMemoryFile, type MemoryItem, type MemorySpace } from './index'
import { memoryTokens } from './text'

export interface RecallHit {
  memory: MemoryItem
  score: number
}

/** Rank `items` for `query` (and/or `tag`); only memories with a match come back, best first. */
export function recallMemories(items: MemoryItem[], query: string, o: { tag?: string; limit?: number; preferProject?: boolean } = {}): RecallHit[] {
  const limit = Math.max(1, Math.min(o.limit ?? 8, 30))
  const tag = o.tag?.trim().toLowerCase()
  const q = memoryTokens(query)
  if (!q.length && !tag) return []
  // Count only intersections. Large pasted prompts should not require a full
  // pass over all memories for every word or CJK bigram in the query.
  const counts = new Map(q.map((t) => [t, 0]))
  const docs = items.map((m) => {
    const toks = memoryTokens([m.text, ...(m.tags ?? []).map((t) => t.replace(/-/g, ' '))].join(' ')).filter((t) => counts.has(t))
    for (const t of toks) counts.set(t, counts.get(t)! + 1)
    return { m, toks }
  })
  const idf = new Map(q.map((t) => [t, Math.log(1 + docs.length / (1 + counts.get(t)!))]))
  const max = q.reduce((s, t) => s + idf.get(t)!, 0) || 1
  const hits: RecallHit[] = []
  for (const d of docs) {
    const tagHit = !!tag && (d.m.tags ?? []).includes(tag)
    if (tag && !tagHit && !q.length) continue
    let s = 0
    for (const t of d.toks) s += idf.get(t)!
    let score = s / max
    if (tagHit) score += 0.5
    if (score <= 0) continue
    if (d.m.pinned) score += 0.1
    score += Math.min(0.1, (d.m.uses ?? 0) * 0.01)
    hits.push({ memory: d.m, score: Math.round(score * 1000) / 1000 })
  }
  return hits.sort((a, b) => b.score - a.score
    || (o.preferProject ? Number(b.memory.scope === 'project') - Number(a.memory.scope === 'project') : 0)
    || (b.memory.updatedAt ?? b.memory.createdAt).localeCompare(a.memory.updatedAt ?? a.memory.createdAt)).slice(0, limit)
}

/** count a use for each memory Recall returned (best effort) */
export function noteMemoryUse(home: string, ids: string[], now = new Date()): void {
  if (!ids.length) return
  const data = loadMemoryFile(home)
  const want = new Set(ids)
  let changed = false
  for (const m of data.memories)
    if (want.has(m.id)) {
      m.uses = (m.uses ?? 0) + 1
      m.lastUsedAt = now.toISOString()
      changed = true
    }
  if (changed) saveMemoryFile(home, data)
}

export function createRecallTool(o: { home: string; cwd: string; space?: MemorySpace }): AgentTool<{ query: string; tag?: string; limit?: number }> {
  return defineTool({
    name: RECALL_TOOL,
    kind: 'read',
    description:
      "Search the user's long-term memory (preferences and facts saved in earlier sessions) for this folder and every project. Use it when the task may depend on how the user likes things done or on project facts that are not in the <memory> list. Give a few keywords (any language); optional tag filter. Returns the best matches with their ids.",
    inputSchema: z.object({
      query: z.string().describe('Keywords, e.g. "commit message style" or "测试 框架"'),
      tag: z.string().optional().describe('Only memories with this tag (e.g. "git")'),
      limit: z.number().int().min(1).max(30).optional().describe('Max results (default 8)'),
    }),
    subject: () => ({ tool: RECALL_TOOL, kind: 'read', paths: [] }),
    async execute(i) {
      const items = memoriesFor(o.home, o.cwd, o.space)
      if (!items.length) return { output: 'No memories are saved yet.' }
      const hits = recallMemories(items, i.query ?? '', { ...(i.tag ? { tag: i.tag } : {}), ...(i.limit ? { limit: i.limit } : {}) })
      if (!hits.length) return { output: `No saved memory matches "${i.query}"${i.tag ? ` with tag ${i.tag}` : ''} (${items.length} saved).` }
      try {
        noteMemoryUse(
          o.home,
          hits.map((h) => h.memory.id),
        )
      } catch {
        /* use counts are best effort */
      }
      const lines = hits.map(
        (h) => `- [${h.memory.id}] ${h.memory.text.replace(/\n+/g, ' ')}${h.memory.scope === 'project' ? ' (this project)' : ''}${h.memory.pinned ? ' (pinned)' : ''}${h.memory.tags?.length ? ` #${h.memory.tags.join(' #')}` : ''}`,
      )
      return { output: `${hits.length} of ${items.length} saved memories match:\n${lines.join('\n')}` }
    },
  })
}
