import type { TodoItem } from '@ode/client'
import type { McpResponse, SkillSummary } from '@ode/server'
import { Check, ChevronRight, Circle, CircleDot, RotateCw, Search, X } from 'lucide-react'
import { useState } from 'react'
import { Collapse } from './Collapse'
import { Spinner } from './Tool'
import { t as tr, tn } from '../i18n'
import { tj } from '../i18n/react'

export type PanelId = 'plan' | 'side' | 'agents' | 'mcp' | 'skills' | 'hooks' | 'audit' | 'git' | 'file' | 'search'

export function PlanPanel({ todos }: { todos: TodoItem[] }) {
  if (!todos.length) return <Empty>{tr("The agent's plan appears here when it works through multi-step tasks.")}</Empty>
  const done = todos.filter((t) => t.status === 'completed').length
  return (
    <div className="plan">
      <div className="progress" aria-label={tr('{done} of {total} done', { done, total: todos.length })}>
        <div className="progress-bar" style={{ width: `${(done / todos.length) * 100}%` }} />
      </div>
      <ol className="plan-list">
        {todos.map((t, i) => (
          <li key={i} className={t.status}>
            <span className="plan-mark">{t.status === 'completed' ? <Check size={12} strokeWidth={3} /> : t.status === 'in_progress' ? <CircleDot size={14} /> : <Circle size={14} />}</span>
            <span>{t.content}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** MCP server states as shown on the pill (unknown states pass through). */
export const MCP_STATUS: Record<string, string> = { connected: 'connected', connecting: 'connecting', failed: 'failed', disabled: 'disabled' }

const Empty = ({ children }: { children: React.ReactNode }) => <div className="panel-empty">{children}</div>

export function McpPanel({ data, error, onRefresh, onRestart, busy }: { data?: McpResponse; error?: string; onRefresh(): void; onRestart(name: string): void; busy?: string }) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  if (error) return <Empty>{error}</Empty>
  if (!data)
    return (
      <Empty>
        <Spinner /> {tr('Connecting MCP servers…')}
      </Empty>
    )
  const tools = data.servers.reduce((n, s) => n + s.tools.length, 0)
  return (
    <div className="mcp">
      <div className="panel-sub">
        <span>
          {tn(data.servers.length, '{n} server', '{n} servers')} · {tn(tools, '{n} tool', '{n} tools')}
        </span>
        <span className="grow" />
        <button className="icon-btn sm" onClick={onRefresh} title={tr('Reload status')} aria-label={tr('Reload MCP status')}>
          <RotateCw size={13} />
        </button>
      </div>
      {data.servers.length === 0 && (
        <Empty>
          {tj('No MCP servers. Add an {key} map to {project}, {mcp} or {user}.', { key: <code>mcpServers</code>, project: <code>.agent/settings.json</code>, mcp: <code>.mcp.json</code>, user: <code>~/.ode/settings.json</code> })}
        </Empty>
      )}
      {data.servers.map((s) => {
        const isOpen = open[s.name] ?? s.status === 'failed'
        return (
          <div key={s.name} className={`mcp-server ${s.status}`}>
            <button className="mcp-head" onClick={() => setOpen({ ...open, [s.name]: !isOpen })} aria-expanded={isOpen}>
              <span className={`dot ${s.status}`} />
              <span className="mcp-name">{s.name}</span>
              <span className="faint small">{s.tools.length ? tn(s.tools.length, '{n} tool', '{n} tools') : s.transport}</span>
              <span className="grow" />
              <span className={`pill ${s.status}`}>{tr(MCP_STATUS[s.status] ?? s.status)}</span>
              <ChevronRight size={13} className={`chev ${isOpen ? 'rot' : ''}`} />
            </button>
            <Collapse open={isOpen}>
              <div className="mcp-body">
                <div className="mono faint small ellipsis" title={s.target}>
                  {s.target}
                </div>
                {s.server && (
                  <div className="faint small">
                    {s.server.name}
                    {s.server.version ? ` v${s.server.version}` : ''}
                  </div>
                )}
                {s.error && <pre className="out err">{s.error}</pre>}
                {s.tools.map((t) => (
                  <div key={t.name} className="mcp-tool" title={t.name}>
                    <code>{t.tool}</code>
                    {t.readOnly && <span className="pill">{tr('read-only')}</span>}
                    {t.description && <div className="faint small clamp">{t.description.split('\n')[0]}</div>}
                  </div>
                ))}
                {s.status !== 'disabled' && (
                  <button className="btn sm" onClick={() => onRestart(s.name)} disabled={busy === s.name}>
                    {busy === s.name ? <Spinner /> : <RotateCw size={13} />} {tr('Restart')}
                  </button>
                )}
              </div>
            </Collapse>
          </div>
        )
      })}
    </div>
  )
}

export function SkillsPanel({ skills, used, home, onManage }: { skills?: SkillSummary[]; used: Set<string>; home?: string; onManage?: () => void }) {
  const [q, setQ] = useState('')
  if (!skills)
    return (
      <Empty>
        <Spinner /> {tr('Loading skills…')}
      </Empty>
    )
  const ql = q.trim().toLowerCase()
  const shown = skills.filter((s) => !ql || s.name.toLowerCase().includes(ql) || s.description.toLowerCase().includes(ql))
  const where = (s: SkillSummary) => {
    const r = s.root ?? ''
    return (home && r.startsWith(home) ? '~' + r.slice(home.length) : r).replace(/\/skills$/, '')
  }
  return (
    <div className="skills">
      <div className="search-field">
        <Search size={13} />
        <input placeholder={tr('Filter skills')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr('Filter skills')} />
        {q && (
          <button className="icon-btn xs" onClick={() => setQ('')} aria-label={tr('Clear')}>
            <X size={12} />
          </button>
        )}
      </div>
      <div className="panel-sub">
        {tn(skills.length, '{n} skill', '{n} skills')}
        {used.size ? ` · ${tr('{n} used in this session', { n: used.size })}` : ''}
        {onManage && (
          <button className="link skills-manage" onClick={onManage}>
            {tr('Manage in Extensions')}
          </button>
        )}
      </div>
      {shown.map((s) => (
        <div key={s.path} className={`skill ${used.has(s.name) ? 'used' : ''}`} title={s.path}>
          <div className="skill-name">
            <span>{s.name}</span>
            {used.has(s.name) && <span className="pill accent">{tr('loaded')}</span>}
          </div>
          <div className="faint small clamp">{s.description}</div>
          <div className="faint xsmall mono ellipsis">{where(s)}</div>
        </div>
      ))}
      {!shown.length && <Empty>{tr('No skills match “{q}”.', { q })}</Empty>}
    </div>
  )
}
