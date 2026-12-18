import { z } from 'zod'

const line = (max: number) => z.string().trim().min(1).max(max)
const memory = z.object({
  version: z.literal(1), status: z.literal('done'), sessionId: z.string(), workId: z.string(),
  // Quick results deliberately skip independent verification. They remain
  // visible in their original transcript, outside the project reuse index.
  mode: z.literal('council').optional(),
  privateWork: z.boolean().optional(),
  completedAt: z.iso.datetime().optional().catch(undefined),
  // Only display actual top-level exports. Discard damaged metadata without
  // turning arbitrary user text into file-open targets.
  files: z.array(z.object({
    path: z.string().max(85).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ ()（）-]{0,79}\.(docx|xlsx|pdf|pptx|png)$/u),
    format: z.enum(['docx', 'xlsx', 'pdf', 'pptx', 'png']),
    bytes: z.number().int().positive(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).refine(f => f.path.endsWith('.' + f.format))).max(5).optional().catch(undefined),
  title: line(120), summary: line(2000),
  sources: z.array(z.object({ ref: line(2048), digest: z.string().optional() })).max(32),
})

/** Minimal preview for explicit reuse. No messages, file names, table rows or tool input. */
export interface WorkHistoryItem {
  id: string
  title: string
  summary: string
  updatedAt: string
}

/** The desktop preview and the engine agree on eligible receipts. Only the engine reads trusted history. */
export function parseWorkResult(output: string, sessionId: string, callId: string) {
  try {
    const row = memory.safeParse(JSON.parse(output)).data
    if (row && row.sessionId === sessionId && row.workId === callId) return row
  } catch { /* Damaged or compacted receipts cannot be resumed. */ }
}
