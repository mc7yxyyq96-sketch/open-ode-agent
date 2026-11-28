import type { JobInfo } from '@ode/server'
import { ChevronRight, Globe, Square, SquareTerminal, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t as tr } from '../i18n'
import { jobAge, jobsChip, jobStatus, jobTitle, lastLine, sortJobs, tailLines } from '../lib/jobs'
import { maskCommand } from '../lib/mask' // INV-7h
import { findLocalUrls, shortUrl } from '../../../shared/local-urls'

/** Ticks once a second while `on` (live durations). */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

/** Background shell jobs (dev servers, watchers…): a chip under the composer that opens a live list. */
export function JobsChip({ jobs, onKill, onPreview }: { jobs: JobInfo[]; onKill(id: string): Promise<unknown>; onPreview?(url: string): void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const chip = jobsChip(jobs)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => root.current && !root.current.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key, true)
    return () => (document.removeEventListener('mousedown', down), document.removeEventListener('keydown', key, true))
  }, [open])
  useEffect(() => {
    if (!jobs.length) setOpen(false)
  }, [jobs.length])
  if (!chip) return null
  return (
    <div className="jobs" ref={root}>
      <button
        className={`chip jobs-chip ${chip.running ? 'live' : ''} ${open ? 'on' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={chip.title}
      >
        {chip.running ? <span className="pulse" aria-hidden /> : <SquareTerminal size={12} />}
        <span>{chip.label}</span>
      </button>
      {open && <JobsPopover jobs={jobs} onKill={onKill} onPreview={onPreview && ((u) => (setOpen(false), onPreview(u)))} onClose={() => setOpen(false)} />}
    </div>
  )
}

function JobsPopover({ jobs, onKill, onPreview, onClose }: { jobs: JobInfo[]; onKill(id: string): Promise<unknown>; onPreview?(url: string): void; onClose(): void }) {
  const sorted = sortJobs(jobs)
  const running = sorted.filter((j) => j.status === 'running')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(sorted[0] ? [sorted[0].id] : []))
  const [stopping, setStopping] = useState<Set<string>>(new Set())
  const now = useNow(running.length > 0)
  const kill = (ids: string[]) => {
    setStopping((s) => new Set([...s, ...ids]))
    for (const id of ids) void onKill(id).catch(() => setStopping((s) => (s.delete(id), new Set(s))))
  }
  return (
    <div className="jobs-pop" role="dialog" aria-label={tr('Background jobs')}>
      <div className="jobs-pop-head">
        <span className="jobs-pop-title">{tr('Background jobs')}</span>
        <span className="jobs-pop-sub">{running.length ? tr('{n} running · stopped when the session closes', { n: running.length }) : tr('none running')}</span>
        <span className="grow" />
        {running.length > 1 && (
          <button className="queue-btn" onClick={() => kill(running.map((j) => j.id))}>
            <Square size={11} /> {tr('Stop all')}
          </button>
        )}
        <button className="icon-btn sm" onClick={onClose} aria-label={tr('Close')}>
          <X size={14} />
        </button>
      </div>
      <ol className="jobs-list">
        {sorted.map((j) => (
          <JobRow
            key={j.id}
            j={j}
            now={now}
            open={expanded.has(j.id)}
            stopping={stopping.has(j.id) && j.status === 'running'}
            onToggle={() => setExpanded((s) => (s.has(j.id) ? s.delete(j.id) : s.add(j.id), new Set(s)))}
            onKill={() => kill([j.id])}
            onPreview={onPreview}
          />
        ))}
      </ol>
    </div>
  )
}

function JobRow({ j, now, open, stopping, onToggle, onKill, onPreview }: { j: JobInfo; now: number; open: boolean; stopping: boolean; onToggle(): void; onKill(): void; onPreview?(url: string): void }) {
  const st = jobStatus(j)
  const log = useRef<HTMLPreElement>(null)
  const stick = useRef(true)
  const lines = open ? tailLines(j.tail, 200).map(maskCommand) : [] // INV-7h: an echoed key masked
  // follow the log like a terminal unless the user scrolled up
  useLayoutEffect(() => {
    const el = log.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [open, j.tail])
  const titled = !!j.description?.trim()
  const preview = onPreview && j.status === 'running' ? findLocalUrls(j.tail)[0] : undefined
  return (
    <li className={`job-row ${j.status} ${open ? 'open' : ''}`}>
      <div className="job-line">
        <button className="job-head" onClick={onToggle} aria-expanded={open}>
          <ChevronRight size={13} className="chev" />
          <span className={`job-dot ${st.tone}`} aria-hidden />
          <span className="job-title">{jobTitle(j)}</span>
          {titled && <span className="job-cmd mono">{maskCommand(j.command.replace(/\s+/g, ' '))}</span>}
          {!open && j.tail && <span className="job-last mono">{maskCommand(lastLine(j.tail))}</span>}
        </button>
        <span className="job-meta">
          <span className={`job-st ${st.tone}`}>{st.label}</span>
          <span className="mono">{jobAge(j, now)}</span>
          <span className="job-id mono">{j.id}</span>
        </span>
        {preview && (
          <button className="queue-btn job-preview" onClick={() => onPreview!(preview)} title={tr('Open {url} in your browser', { url: preview })}>
            <Globe size={11} /> {shortUrl(preview)}
          </button>
        )}
        {j.status === 'running' && (
          <button className="queue-btn job-kill" onClick={onKill} disabled={stopping} title={tr('Stop {id} (SIGTERM, then SIGKILL)', { id: j.id })}>
            <Square size={11} /> {stopping ? tr('Stopping…') : tr('Stop')}
          </button>
        )}
      </div>
      {open && (
        <pre
          ref={log}
          className="job-log mono"
          tabIndex={0}
          aria-label={tr('Output of {id}', { id: j.id })}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          }}
        >
          {lines.length ? lines.join('\n') : <span className="job-empty">{tr('No output yet')}</span>}
        </pre>
      )}
    </li>
  )
}
