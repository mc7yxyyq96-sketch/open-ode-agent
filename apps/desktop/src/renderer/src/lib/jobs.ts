import { t, tn } from '../i18n'
import type { JobInfo } from '@ode/server'
import { maskCommand } from './mask' // INV-7h
import { findLocalUrls } from '../../../shared/local-urls'
/** Pure helpers for the background-jobs chip, popover and Bash cards (BL-023). */

export type JobLike = Pick<JobInfo, 'id' | 'command' | 'status' | 'startedAt'> & Partial<Pick<JobInfo, 'description' | 'endedAt' | 'exitCode' | 'signal' | 'tail'>>

/** "4s", "2m 05s", "1h 03m" */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return t('{s}s', { s })
  const m = Math.floor(s / 60)
  if (m < 60) return t('{m}m {ss}s', { m, ss: String(s % 60).padStart(2, '0') })
  return t('{h}h {mm}m', { h: Math.floor(m / 60), mm: String(m % 60).padStart(2, '0') })
}

const ms = (t: string | number | undefined) => (typeof t === 'number' ? t : t ? Date.parse(t) : NaN)

export function jobAge(j: JobLike, now: number): string {
  const end = j.endedAt ? ms(j.endedAt) : now
  return duration(end - ms(j.startedAt) || 0)
}

/** short status word for a row */
export function jobStatus(j: JobLike): { label: string; tone: 'run' | 'ok' | 'err' | 'muted' } {
  if (j.status === 'running') return { label: t('Running'), tone: 'run' }
  if (j.status === 'killed') return { label: t('Stopped'), tone: 'muted' }
  if (j.status === 'failed') return { label: t('Failed to start'), tone: 'err' }
  if (j.exitCode === 0) return { label: t('Exited {code}', { code: 0 }), tone: 'ok' }
  if (j.exitCode == null && j.signal) return { label: j.signal, tone: 'err' }
  return { label: t('Exited {code}', { code: String(j.exitCode) }), tone: 'err' }
}

/** What the chip says: running jobs first, otherwise how many ended. */
export function jobsChip(jobs: JobLike[]): { running: number; label: string; title: string } | null {
  if (!jobs.length) return null
  const running = jobs.filter((j) => j.status === 'running').length
  const failed = jobs.filter((j) => jobStatus(j).tone === 'err').length
  const label = running ? t('{n} running', { n: running }) : t('{n} finished', { n: jobs.length })
  const parts = [tn(jobs.length, '{n} background job', '{n} background jobs')]
  if (running) parts.push(t('{n} running', { n: running }))
  if (failed) parts.push(t('{n} failed', { n: failed }))
  return { running, label, title: parts.join(' · ') }
}

/** Running jobs first (newest first), then ended ones (most recent first). */
export function sortJobs<T extends JobLike>(jobs: T[]): T[] {
  return [...jobs].sort((a, b) => {
    const ra = a.status === 'running' ? 1 : 0
    const rb = b.status === 'running' ? 1 : 0
    if (ra !== rb) return rb - ra
    return ms(b.endedAt ?? b.startedAt) - ms(a.endedAt ?? a.startedAt)
  })
}

/** Last `n` non-empty-trailing lines of a tail, for the preview line and the expanded log. */
export function tailLines(tail: string | undefined, n: number): string[] {
  if (!tail) return []
  const lines = tail.replace(/\s+$/, '').split('\n')
  // the tail is a window into a longer log: drop a cut-off first line
  if (lines.length > n) return lines.slice(-n)
  return lines.filter((l, i) => i > 0 || l.trim() !== '')
}

export function lastLine(tail: string | undefined): string {
  return tailLines(tail, 1)[0]?.trim() ?? ''
}

/** Label a job by its description, else its command. */
export function jobTitle(j: JobLike): string {
  return j.description?.trim() || maskCommand(j.command.replace(/\s+/g, ' '))
}

/**
 * Parse a background Bash result ("Started background job bg-1 (pid 42)…Output so far:\n…\nRead new output with…")
 * into the job id and just the output, without the instructions meant for the model.
 */
export function parseBackgroundResult(output: string | undefined): { id?: string; pid?: number; ended: boolean; body: string } {
  if (!output) return { ended: false, body: '' }
  const started = /^Started background job (bg-\d+)(?: \(pid (\d+)\))?/.exec(output)
  const ended = /^Background job (bg-\d+) /.exec(output)
  if (!started && !ended) return { ended: false, body: output }
  const m = /\nOutput(?: so far)?:\n([\s\S]*?)(?:\nRead new output with[\s\S]*)?$/.exec(output)
  const body = m ? m[1]!.replace(/\s+$/, '') : ''
  return { id: (started ?? ended)![1], pid: started?.[2] ? Number(started[2]) : undefined, ended: !!ended, body: body === '(no output yet)' || body === '(no output)' ? '' : body }
}

/** Local dev-server addresses printed by background jobs (BL-060a), newest running jobs first. */
export function jobServers(jobs: JobLike[]): { url: string; jobId: string; title: string; running: boolean }[] {
  const out: { url: string; jobId: string; title: string; running: boolean }[] = []
  const seen = new Set<string>()
  for (const j of sortJobs(jobs))
    for (const url of findLocalUrls(j.tail)) {
      if (seen.has(url)) continue
      seen.add(url)
      out.push({ url, jobId: j.id, title: j.description || maskCommand(j.command), running: j.status === 'running' })
    }
  return out
}

/**
 * Which previews to auto-open now: the first local URL of each running job not handled before.
 * `handled` (job ids) is updated in place so a job opens at most once, even if the user closes the tab.
 */
export function previewsToOpen(jobs: JobLike[], handled: Set<string>): { jobId: string; url: string; title: string }[] {
  const out: { jobId: string; url: string; title: string }[] = []
  for (const j of jobs) {
    if (handled.has(j.id)) continue
    if (j.status !== 'running') {
      // ended before printing a URL (or we only saw it afterwards): never pop a dead server
      if (j.endedAt) handled.add(j.id)
      continue
    }
    const url = findLocalUrls(j.tail)[0]
    if (!url) continue
    handled.add(j.id)
    out.push({ jobId: j.id, url, title: j.description || maskCommand(j.command) })
  }
  return out
}
