import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { defineTool } from '../tools/types'

// BL-029a: plan mode ends with a Markdown plan document the user can review, edit and execute.

export const PLAN_TOOL = 'PresentPlan'

/** modes a plan can be executed in (plan mode itself is read-only, so it can't execute anything) */
export const PLAN_EXECUTE_MODES = ['default', 'acceptEdits', 'auto', 'fullAccess'] as const
export type PlanExecuteMode = (typeof PLAN_EXECUTE_MODES)[number]

/** the latest plan of a session (kept in its meta as `plan`) */
export interface PlanRecord {
  /** absolute path of the document */
  path: string
  /** path relative to the session's cwd, for display (`.ode/plans/<session>.md`) */
  relPath: string
  title: string
  /** top-level steps found in the document */
  steps: string[]
  savedAt: string
  /** `tool`: the model called PresentPlan; `answer`: its final plan-mode answer was saved as the plan */
  source: 'tool' | 'answer'
  /** 1 for the first plan of the session, +1 for every revision */
  version: number
  /** sha256 of the document as written, to tell whether the user edited it before executing */
  hash: string
  /** stored index of the assistant message holding the plan */
  index?: number
  /** set once the user ran it: when, and in which mode */
  executedAt?: string
  executedMode?: PlanExecuteMode
}

const MAX_PLAN_CHARS = 60_000

export const planInput = z.object({
  title: z.string().min(1).max(120).describe('Short name of the plan, e.g. "Add CSV export to the orders page"'),
  plan: z
    .string()
    .min(1)
    .max(MAX_PLAN_CHARS)
    .describe('The plan as Markdown: context, numbered steps (files to change and how), risks, and how to verify it. No top-level # title; it is added from `title`.'),
})
export type PlanInput = z.infer<typeof planInput>

/**
 * Plan mode's hand-off. The session loop runs this tool itself (it writes the document and emits
 * `plan.saved`), so `execute` is never reached from a normal turn. Only offered in plan mode.
 */
export const planTool = defineTool({
  name: PLAN_TOOL,
  kind: 'read',
  description:
    'Plan mode only. When your investigation is done, present the implementation plan to the user with this tool instead of writing it as a chat answer. It is saved as a Markdown document the user can review, edit and execute with one click. Include: a short context paragraph, numbered steps naming the files to change and what changes, risks or open questions, and how to verify the result (tests, commands). Call it once per plan; call it again with the full revised plan when the user asks for changes. After calling it, end your turn with one short sentence; do not start implementing.',
  inputSchema: planInput,
  subject: () => ({ tool: PLAN_TOOL, kind: 'read', paths: [] }),
  async execute() {
    return { output: 'PresentPlan is handled by the session.', isError: true }
  },
})

export const PLAN_PROMPT =
  'You are in plan mode: investigate read-only, settle open points with the user if needed, then present the plan with the PresentPlan tool. Do not write the plan as a chat answer and do not start implementing; the user executes the plan from the app.'

/** where a session's plan lives */
export function planPath(cwd: string, sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'session'
  return path.join(cwd, '.ode', 'plans', `${safe}.md`)
}

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex')

/** strip a leading `# heading` (the title is written from `title`) */
function bodyOf(markdown: string, title: string): string {
  const t = markdown.replace(/\r\n/g, '\n').trim()
  const m = /^#\s+(.+)\n+/.exec(t)
  if (m && m[1].trim().toLowerCase() === title.trim().toLowerCase()) return t.slice(m[0].length).trim()
  return t
}

/** The document: `# title`, then the plan body. */
export function renderPlanDocument(title: string, markdown: string): string {
  return `# ${title.replace(/\s+/g, ' ').trim()}\n\n${bodyOf(markdown, title)}\n`
}

/**
 * The plan's top-level steps: ordered list items at the left margin (`1. …`, `2) …`); without those,
 * checkbox items, then `## Step …` style headings, then top-level bullets. Markdown emphasis is stripped.
 */
export function planSteps(markdown: string): string[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let fence = false
  const plain: string[] = []
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) {
      fence = !fence
      continue
    }
    if (!fence) plain.push(l)
  }
  const clean = (s: string) =>
    s
      .replace(/\*\*|__|`/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160)
  const pick = (re: RegExp) => plain.map((l) => re.exec(l)?.[1]).filter((x): x is string => !!x && !!clean(x)).map(clean)
  for (const re of [/^\d{1,3}[.)]\s+(.+)$/, /^[-*+]\s+\[[ xX]\]\s+(.+)$/, /^#{2,4}\s+(?:step\s*\d+[:.)-]?\s*|\d{1,3}[.)]\s+)(.+)$/i, /^[-*+]\s+(.+)$/]) {
    const found = pick(re)
    if (found.length) return found.slice(0, 50)
  }
  return []
}

/** a final plan-mode answer that reads like a plan (worth saving when the model didn't call PresentPlan) */
export function looksLikePlan(text: string): boolean {
  const t = text.trim()
  if (t.length < 160) return false
  return planSteps(t).length >= 2
}

/** a title for a plan saved from an answer: its first heading, else the first line */
export function planTitleFrom(text: string, fallback = 'Plan'): string {
  const t = text.trim()
  const h = /^#{1,3}\s+(.+)$/m.exec(t)?.[1] ?? t.split('\n').find((l) => l.trim())?.replace(/^[#>*\-\s]+/, '')
  const s = (h ?? '').replace(/\*\*|__|`/g, '').replace(/[:：]\s*$/, '').replace(/\s+/g, ' ').trim()
  return (s.length > 80 ? `${s.slice(0, 79)}…` : s) || fallback
}

/** Write the plan document (atomically) and describe it. */
export function savePlan(o: {
  cwd: string
  sessionId: string
  title: string
  markdown: string
  source: PlanRecord['source']
  previous?: PlanRecord
  index?: number
  now?: Date
}): { record: PlanRecord; document: string } {
  const file = planPath(o.cwd, o.sessionId)
  const title = o.title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Plan'
  const document = renderPlanDocument(title, o.markdown.slice(0, MAX_PLAN_CHARS))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, document)
  fs.renameSync(tmp, file)
  const record: PlanRecord = {
    path: file,
    relPath: path.relative(o.cwd, file) || file,
    title,
    steps: planSteps(bodyOf(o.markdown, title)),
    savedAt: (o.now ?? new Date()).toISOString(),
    source: o.source,
    version: (o.previous?.version ?? 0) + 1,
    hash: hashOf(document),
    ...(o.index !== undefined ? { index: o.index } : {}),
  }
  return { record, document }
}

/** The document as it is now on disk; `edited` when the user changed it after it was saved. */
export function readPlan(record: PlanRecord): { document: string; edited: boolean } | undefined {
  try {
    const document = fs.readFileSync(record.path, 'utf8')
    return { document, edited: hashOf(document) !== record.hash }
  } catch {
    return undefined
  }
}

export const PLAN_MODE_LABEL: Record<PlanExecuteMode, string> = { default: 'Ask before edits', acceptEdits: 'Accept edits', auto: 'Auto', fullAccess: 'Full access' }

/** what the user's "Execute plan" turn says: a short visible line and the hidden brief for the model */
export function executePlanMessage(record: PlanRecord, current: { document: string; edited: boolean } | undefined): { text: string; context: string } {
  const doc = current?.document ?? ''
  const brief = [
    `The user approved the plan "${record.title}" (saved at ${record.relPath}) and asked you to execute it now.`,
    current?.edited ? 'The user edited the document after you wrote it: follow the version below, not the one you presented.' : '',
    current ? '' : 'The plan file could not be read; follow the plan you presented earlier in this conversation.',
    'Work through the steps in order. Keep a todo list with TodoWrite (one item per step) and mark items as you finish them. If a step turns out to be wrong, adapt it and say why. When you are done, verify the result as the plan describes and summarise what changed.',
    doc ? `<plan path="${record.relPath}">\n${doc.slice(0, MAX_PLAN_CHARS).trim()}\n</plan>` : '',
  ]
  return { text: `Execute the plan: ${record.title}`, context: brief.filter(Boolean).join('\n\n') }
}
