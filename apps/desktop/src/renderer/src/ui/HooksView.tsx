import { describeHook, type HookItem } from '@ode/client'
import type { HooksResponse } from '@ode/server'
import { CircleAlert, Power, RotateCw, ShieldAlert, Webhook } from 'lucide-react'
import { useState } from 'react'
import { relTime } from '../lib/dates'
import { canEnable, fmtMs, groupHooks, outcomeLabel, runTone, shortFile, summarize, type HookRunRow, type Tone } from '../lib/hooks-panel'
import { Collapse } from './Collapse'
import { PanelEmpty, PanelError } from './Panels'
import { Spinner } from './Tool'
import { t as tr, tn } from '../i18n'
import { tj } from '../i18n/react'

/** Where a hook is configured (shown translated). */
export const SCOPE: Record<string, string> = { project: 'project', local: 'local', user: 'user' }

const ms = fmtMs
const short = (c: string) => (c.length > 48 ? c.slice(0, 47) + '…' : c)

/** Detail line for a run: the hook's reason/message, or the command it ran. */
const detail = (h: HookItem) => h.message ?? (h.outcome === 'ok' ? undefined : tr('exit {code}', { code: h.exitCode ?? '—' }))

function HookIcon({ h, size = 12 }: { h: HookItem; size?: number }) {
  const { tone } = describeHook(h)
  if (tone === 'err') return <CircleAlert size={size} />
  if (tone === 'warn') return <ShieldAlert size={size} />
  return <Webhook size={size} />
}

/** Hook runs attached to a tool call: one compact line each, under the card or row. */
export function HookChips({ hooks, card }: { hooks?: HookItem[]; card?: boolean }) {
  if (!hooks?.length) return null
  return (
    <div className={`hook-chips ${card ? 'in-card' : ''}`}>
      {hooks.map((h, i) => {
        const { tone } = describeHook(h)
        const d = h.outcome === 'blocked' && h.effect === 'blocked_tool' ? undefined : detail(h) // the perm note already shows the reason
        return (
          <div key={i} className={`hook-chip ${tone}`} title={`${h.matcher ? tr('{event} hook (matcher {matcher})', { event: h.event, matcher: h.matcher }) : tr('{event} hook', { event: h.event })}\n${h.command}`}>
            <HookIcon h={h} size={11} />
            <span className="hook-ev">{h.event}</span>
            <span className="hook-cmd mono">{short(h.command)}</span>
            {h.outcome !== 'ok' && <span className="hook-out">{h.outcome === 'blocked' ? (h.event === 'PostToolUse' ? tr('feedback') : tr('blocked')) : h.outcome === 'timeout' ? tr('timed out') : tr('failed')}</span>}
            {d && <span className="hook-msg">{d}</span>}
            <span className="hook-ms">{ms(h.durationMs)}</span>
          </div>
        )
      })}
    </div>
  )
}

/** A hook run outside a tool call (Stop / UserPromptSubmit / SessionStart): a slim transcript row. */
export function HookNote({ h }: { h: HookItem }) {
  const [open, setOpen] = useState(false)
  const { title, tone } = describeHook(h)
  const d = detail(h)
  return (
    <div className={`hook-note ${tone}`} role={tone === 'err' ? 'alert' : undefined}>
      <button className="hook-note-head" onClick={() => setOpen(!open)} aria-expanded={open} title={tr('Show the hook command')}>
        <HookIcon h={h} />
        <span className="hook-title">{title}</span>
        {d && <span className="hook-msg">{d}</span>}
        <span className="hook-ms">{ms(h.durationMs)}</span>
      </button>
      {open && (
        <div className="hook-note-cmd mono">
          <span className="faint">{h.event}{h.matcher ? ` · ${h.matcher}` : ''} ·</span> {h.command}
        </div>
      )}
    </div>
  )
}

/** "Not sent" footer for a prompt a UserPromptSubmit hook rejected. */
export function BlockedPrompt({ reason, onEdit }: { reason: string; onEdit: () => void }) {
  return (
    <div className="prompt-blocked" role="alert">
      <ShieldAlert size={12} />
      <span>{tj('Not sent — {reason}', { reason: <span className="why">{reason}</span> })}</span>
      <button className="link-btn" onClick={onEdit}>
        {tr('Edit & resend')}
      </button>
    </div>
  )
}

const ToneIcon = ({ tone, size = 12 }: { tone: Tone; size?: number }) => (tone === 'err' ? <CircleAlert size={size} /> : tone === 'warn' ? <ShieldAlert size={size} /> : <Webhook size={size} />)

function RunRow({ r, cwd, showCwd }: { r: HookRunRow; cwd: string; showCwd?: boolean }) {
  const [open, setOpen] = useState(false)
  const tone = runTone(r)
  const subject = r.toolName ?? r.matcher
  return (
    <div className={`hook-run ${tone} ${open ? 'open' : ''}`}>
      <button className="hook-run-head" onClick={() => setOpen(!open)} aria-expanded={open} title={new Date(r.at).toLocaleString()}>
        <ToneIcon tone={tone} />
        <span className="hook-ev">{r.event}</span>
        {subject && <span className="faint small">{subject}</span>}
        <span className="hook-cmd mono">{r.command}</span>
        <span className="grow" />
        {tone !== 'ok' && <span className="hook-out">{outcomeLabel(r)}</span>}
        <span className="hook-ms">{relTime(r.at)}</span>
      </button>
      <Collapse open={open}>
        <div className="hook-run-body">
          {r.message && <div className="hook-run-msg">{r.message}</div>}
          <div className="hook-run-meta faint small">
            <span>{tr('exit {code}', { code: r.exitCode ?? '—' })}</span>
            <span>{fmtMs(r.durationMs)}</span>
            {r.sessionId && <span className="mono">{tr('session {id}', { id: r.sessionId.slice(0, 8) })}</span>}
            {showCwd && r.cwd && r.cwd !== cwd && <span className="mono">{r.cwd}</span>}
          </div>
          {r.stderr && r.stderr !== r.message?.trim() && <pre className={`out ${tone === 'err' ? 'err' : ''}`}>{r.stderr}</pre>}
        </div>
      </Collapse>
    </div>
  )
}

/** Side panel: hooks configured for this workspace (by event, with their last run) and recent runs from the hook log. */
export function HooksPanel({ data, error, home, busy, onRefresh, onToggle }: { data?: HooksResponse; error?: string; home?: string; busy?: boolean; onRefresh(): void; onToggle(disabled: boolean): void }) {
  if (error) return <PanelError error={error} onRefresh={onRefresh} />
  if (!data)
    return (
      <div className="panel-empty">
        <Spinner /> {tr('Loading hooks…')}
      </div>
    )
  const sum = summarize(data)
  const groups = groupHooks(data.hooks)
  const short = (f: string) => shortFile(f, data.cwd, home)
  return (
    <div className="hooks-panel">
      <div className="panel-sub">
        <span>
          {tn(sum.hooks, '{n} hook', '{n} hooks')}
          {sum.runs ? ` · ${tn(sum.runs, '{n} recent run', '{n} recent runs')}` : ''}
          {sum.failed ? <span className="hp-bad"> · {tr('{n} failed', { n: sum.failed })}</span> : null}
        </span>
        <span className="grow" />
        {(data.hooks.length > 0 || data.disabled) && (
          <button
            className={`btn sm hp-toggle ${data.disabled ? '' : 'on'}`}
            onClick={() => onToggle(!data.disabled)}
            disabled={busy || (data.disabled && !canEnable(data))}
            aria-pressed={!data.disabled}
            title={data.disabled ? (canEnable(data) ? tr('Remove disableAllHooks from {file}', { file: short(data.localFile) }) : tr('Set in {files}', { files: data.disabledBy.map(short).join(', ') })) : tr('Writes disableAllHooks to {file}', { file: short(data.localFile) })}
          >
            {busy ? <Spinner /> : <Power size={12} />} {data.disabled ? tr('Off') : tr('On')}
          </button>
        )}
        <button className="icon-btn sm" onClick={onRefresh} title={tr('Reload hooks and runs')} aria-label={tr('Reload hooks')}>
          <RotateCw size={13} />
        </button>
      </div>
      {data.disabled && (
        <div className="hp-banner" role="status">
          <Power size={13} />
          <span>
            {tj('All hooks are off — {key} in {files}', { key: <code>disableAllHooks</code>, files: data.disabledBy.map((f) => <code key={f}>{short(f)}</code>) })}
            {!canEnable(data) && tr('. Edit that file to turn them back on.')}
          </span>
        </div>
      )}
      {!data.hooks.length && !data.disabled && (
        <PanelEmpty color="orange">
          <span>
            {tj('No hooks. Add a {hooks} map to {project} or {user} — the same shape as Claude Code, e.g.', { hooks: <code>hooks</code>, project: <code>.agent/settings.json</code>, user: <code>~/.ode/settings.json</code> })}
          </span>
          <pre className="hp-example mono">{`"PreToolUse": [{ "matcher": "Bash",\n  "hooks": [{ "type": "command",\n    "command": "sh guard.sh" }] }]`}</pre>
        </PanelEmpty>
      )}
      {groups.map((g) => (
        <section key={g.event} className={`hp-group ${data.disabled ? 'off' : ''}`}>
          <div className="hp-event">
            <span>{g.event}</span>
            <span className="count">{g.hooks.length}</span>
          </div>
          {g.hooks.map((h, i) => {
            const last = h.stats?.last
            const tone = last ? runTone(last) : undefined
            return (
              <div key={i} className="hp-hook" title={`${h.command}\n${short(h.file)} · ${tr('timeout {s}s', { s: h.timeoutS })}`}>
                <div className="hp-hook-top">
                  <span className={`dot ${tone === 'err' ? 'failed' : tone === 'warn' ? 'connecting' : last ? 'connected' : ''}`} />
                  <code className="hp-cmd">{h.command}</code>
                  {h.matcher && <span className="pill">{h.matcher}</span>}
                </div>
                <div className="hp-hook-meta faint xsmall">
                  <span className={`hp-scope ${h.scope}`}>{SCOPE[h.scope] ? tr(SCOPE[h.scope]!) : h.scope}</span>
                  <span className="mono ellipsis">{short(h.file)}</span>
                  <span className="grow" />
                  {h.stats ? (
                    <span>
                      {tn(h.stats.runs, '{n} run', '{n} runs')}
                      {h.stats.failures ? <span className="hp-bad"> · {tr('{n} failed', { n: h.stats.failures })}</span> : null} · {last && outcomeLabel(last)} {last && relTime(last.at)}
                    </span>
                  ) : (
                    <span>{tr('not run yet')}</span>
                  )}
                </div>
              </div>
            )
          })}
        </section>
      ))}
      {data.runs.length > 0 && (
        <section className="hp-runs">
          <div className="hp-event">
            <span>{tr('Recent runs')}</span>
            <span className="grow" />
            <span className="faint xsmall mono" title={data.logFile}>
              {short(data.logFile)}
            </span>
          </div>
          {data.runs.map((r, i) => (
            <RunRow key={`${r.at}-${i}`} r={r} cwd={data.cwd} />
          ))}
        </section>
      )}
    </div>
  )
}

/** Panel tab badge: hook count, flagged when the latest run of any hook failed. */
export function hooksBadge(d?: HooksResponse): { n: string; warn: boolean } {
  if (!d?.hooks.length) return { n: '', warn: false }
  return { n: d.disabled ? tr('off') : String(d.hooks.length), warn: d.hooks.some((h) => h.stats?.last && runTone(h.stats.last) === 'err') }
}
