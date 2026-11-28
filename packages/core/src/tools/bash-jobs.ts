import { z } from 'zod'
import { describeJob, type JobInfo } from './background'
import { defineTool, truncate } from './types'

const listText = (jobs: JobInfo[]) =>
  jobs.length
    ? jobs.map((j) => `- ${j.id}: ${describeJob(j)} — ${j.command}${j.description ? ` (${j.description})` : ''}`).join('\n')
    : 'No background jobs in this session.'

/** Read what a background job printed since the last read (or list jobs). */
export const bashOutputTool = defineTool({
  name: 'BashOutput',
  kind: 'read',
  description:
    'Read new output from a background job started with Bash run_in_background (only what was printed since your last read), plus its status. ' +
    'Optional `filter` keeps matching lines only (a JavaScript regex). Without bash_id it lists all jobs.',
  inputSchema: z.object({
    bash_id: z.string().optional().describe('Job id, e.g. "bg-1"; omit to list jobs'),
    filter: z.string().optional().describe('Regex; only matching lines are returned'),
  }),
  subject: () => ({ tool: 'BashOutput', kind: 'read', paths: [] }),
  async execute(i, ctx) {
    if (!ctx.jobs) return { output: 'Background jobs are not available in this session.', isError: true }
    if (!i.bash_id) return { output: listText(ctx.jobs.list()) }
    if (!ctx.jobs.get(i.bash_id)) return { output: `No background job "${i.bash_id}".\n${listText(ctx.jobs.list())}`, isError: true }
    let filter: RegExp | undefined
    if (i.filter) {
      try {
        filter = new RegExp(i.filter)
      } catch (e: any) {
        return { output: `Invalid filter regex: ${e?.message ?? e}`, isError: true }
      }
    }
    const r = ctx.jobs.read(i.bash_id, { filter })
    const out = truncate(r.output.trimEnd())
    const head = `${r.job.id} ${describeJob(r.job)}: ${r.job.command}`
    const missed = r.missed ? `\n[${r.missed} earlier characters were dropped from the buffer]` : ''
    return { output: `${head}${missed}\n${out ? out : filter ? '(no new matching lines)' : '(no new output)'}` }
  },
})

/** Stop a background job (process group: SIGTERM, then SIGKILL). */
export const killBashTool = defineTool({
  name: 'KillBash',
  kind: 'read',
  description: 'Stop a background job started with Bash run_in_background (the whole process group). Use it when a dev server or watcher is no longer needed.',
  inputSchema: z.object({ bash_id: z.string().describe('Job id, e.g. "bg-1"') }),
  subject: () => ({ tool: 'KillBash', kind: 'read', paths: [] }),
  async execute(i, ctx) {
    if (!ctx.jobs) return { output: 'Background jobs are not available in this session.', isError: true }
    const j = ctx.jobs.get(i.bash_id)
    if (!j) return { output: `No background job "${i.bash_id}".\n${listText(ctx.jobs.list())}`, isError: true }
    if (j.status !== 'running') return { output: `${j.id} already ${describeJob(j)}.` }
    const done = await ctx.jobs.kill(i.bash_id)
    return { output: `Stopped ${done.id} (${done.command}); ${describeJob(done)}.` }
  },
})
