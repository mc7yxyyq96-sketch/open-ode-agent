import type { Starter, StarterKind } from '@ode/core'
import type { ConfigResponse, SessionSummary, WorkspaceResponse } from '@ode/server'
import {
  ArrowRight,
  BookOpen,
  Bug,
  ChevronsUpDown,
  CircleCheck,
  FileDiff,
  FileSearch,
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequestDraft,
  KeyRound,
  Plug,
  ListTodo,
  Layers,
  Package,
  Rocket,
  ShieldCheck,
  StickyNote,
  TestTube2,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { relTime } from '../lib/dates'
import { FALLBACK_STARTERS, localStarters, projectFacts, recentProjects, type Fact, type RecentProject } from '../lib/workspace'
import { Kbd, Menu } from './Menu'
import { modKey } from './hooks'
import { projectName } from './Sidebar'
import { t, tn } from '../i18n'
import { OdeMark } from './OdeMark'
import { useFold } from '../lib/fold-mode'

const short = (p: string, home?: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p)

/** asks the app shell to open the Connections page (avoids threading a callback through every caller) */
export const OPEN_CONNECTIONS = 'agent:open-connections'
export const openConnections = () => window.dispatchEvent(new Event(OPEN_CONNECTIONS))

export function ConnectCard({ config, compact }: { config?: ConfigResponse; compact?: boolean }) {
  const fold = useFold()
  if (!config || config.providers.some((p) => p.id !== 'mock' && p.available)) return null
  // never env var names here: a key is added on Connections
  if (compact)
    return (
      <div className="connect compact" role="note">
        <KeyRound size={14} className="connect-key" />
        <span>
          <b>{t('No model provider connected.')}</b> <span className="faint">{t('Add a key to start.')}</span>
        </span>
        <button className="btn xs primary connect-open" onClick={openConnections}>
          {t('Connect')} {fold && <ArrowRight size={13} aria-hidden />}
        </button>
      </div>
    )
  return (
    <div className="connect">
      <div className="connect-icon">
        <KeyRound size={18} />
      </div>
      <div>
        <div className="connect-title">{t('Connect a model provider')}</div>
        <p className="faint">{t('Paste a key for DeepSeek, OpenAI, Anthropic or another provider. It is encrypted with your OS keychain and only the local agent server sees it.')}</p>
        <div className="connect-actions">
          <button className="btn sm primary connect-open" onClick={openConnections}>
            <Plug size={13} /> {t('Connect a provider')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function Welcome({ sessions, home, config, onOpenFolder, onOpenProject }: { sessions: SessionSummary[]; home?: string; config?: ConfigResponse; onOpenFolder(): void; onOpenProject(cwd: string): void }) {
  const recent = recentProjects(sessions)
  return (
    <div className="welcome">
      <div className="hero">
        <div className="hero-mark" aria-hidden>
          <OdeMark size={26} tone="solid" />
        </div>
        <div className="hero-brand">{t('Welcome to Open Ode Agent')}</div>
        <h1>{t('What are we building?')}</h1>
        <p className="faint">{t('Open a project folder. The agent reads your code, proposes changes as diffs and asks before it edits files or runs commands.')}</p>
      </div>
      <ConnectCard config={config} />
      <div className="welcome-grid">
        <button className="tile primary" onClick={onOpenFolder}>
          <FolderOpen size={18} />
          <span className="tile-title">{t('Open folder…')}</span>
          <span className="faint small">{t('Start a session in any project')}</span>
          <span className="tile-kbd">
            <Kbd>{modKey()}</Kbd>
            <Kbd>O</Kbd>
          </span>
        </button>
        {recent.length > 0 && (
          <div className="recent">
            <div className="recent-head">{t('Recent projects')}</div>
            {recent.map((r) => (
              <button key={r.cwd} className="recent-item" onClick={() => onOpenProject(r.cwd)} title={r.cwd}>
                <Folder size={15} className="faint" />
                <span className="recent-name">{projectName(r.cwd)}</span>
                <span className="recent-path mono">{short(r.cwd, home)}</span>
                <span className="grow" />
                <span className="faint small recent-when" title={new Date(r.at).toLocaleString()}>
                  {tn(r.n, '{n} session', '{n} sessions')} · {relTime(r.at)}
                </span>
                <ArrowRight size={14} className="go" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const STARTER_ICON: Record<StarterKind, ReactNode> = {
  explain: <FileSearch size={16} />,
  review: <GitPullRequestDraft size={16} />,
  tests: <Bug size={16} />,
  'setup-tests': <TestTube2 size={16} />,
  todos: <ListTodo size={16} />,
  lint: <ShieldCheck size={16} />,
  readme: <BookOpen size={16} />,
  scaffold: <Rocket size={16} />,
  plan: <StickyNote size={16} />,
}

const FACT_ICON: Record<Fact['kind'], ReactNode> = {
  branch: <GitBranch size={12} />,
  changed: <FileDiff size={12} />,
  clean: <CircleCheck size={12} />,
  stack: <Layers size={12} />,
  pm: <Package size={12} />,
  todos: <ListTodo size={12} />,
}


/** looks like a shell command (shown in mono), as opposed to a count like "3 in code" */
const isCommand = (s: Starter) => (s.id === 'tests' || s.id === 'lint') && !!s.detail

export type WorkspaceState = { cwd: string; sid?: string; data?: WorkspaceResponse; failed?: boolean }

export function SessionStart({
  cwd,
  home,
  config,
  workspace,
  sessions,
  onPick,
  onOpenProject,
  onOpenFolder,
}: {
  cwd: string
  home?: string
  config?: ConfigResponse
  workspace?: WorkspaceState
  sessions: SessionSummary[]
  onPick(s: Starter): void
  onOpenProject(cwd: string): void
  onOpenFolder(): void
  /** ui-simple: no longer shown here (the composer shows the mode and model right below); kept so callers compile */
  modeChip?: ReactNode
  modelChip?: ReactNode
  /** which plugins the session loads (opens the picker) */
  pluginsChip?: ReactNode
}) {
  const ws = workspace?.cwd === cwd ? workspace : undefined
  const loading = !ws?.data && !ws?.failed
  const starters = localStarters(ws?.data?.starters ?? (ws?.failed ? FALLBACK_STARTERS : []), ws?.data?.profile)
  const profile = ws?.data?.profile
  const facts = profile ? projectFacts(profile) : []
  const recents: RecentProject[] = recentProjects(sessions, { exclude: cwd, limit: 6 })
  return (
    <div className="welcome session-start">
      <div className="hero small">
        <div className="hero-mark" aria-hidden>
          <OdeMark size={26} tone="solid" />
        </div>
        <div className="proj-title">
          <h1>{projectName(cwd)}</h1>
          <Menu
            label={t('Switch project')}
            width={340}
            items={[
              ...recents.map((r) => ({
                id: r.cwd,
                section: t('Recent projects'),
                icon: <Folder size={14} />,
                label: projectName(r.cwd),
                description: <span className="mono">{short(r.cwd, home)}</span>,
                hint: relTime(r.at),
              })),
              { id: '__open', section: recents.length ? t('Other') : undefined, icon: <FolderOpen size={14} />, label: t('Open folder…'), hint: `${modKey()}O` },
            ]}
            onSelect={(id) => (id === '__open' ? onOpenFolder() : onOpenProject(id))}
            trigger={({ toggle, ref, ...a }) => (
              <button ref={ref} {...a} className="icon-btn sm proj-switch" onClick={toggle} aria-label={t('Switch project')} title={t('Switch project')}>
                <ChevronsUpDown size={15} />
              </button>
            )}
          />
        </div>
        <p className="faint mono">{short(cwd, home)}</p>
        {profile?.description && <p className="ws-desc">{profile.description}</p>}
        <div className="facts" aria-label={t('Project facts')} aria-busy={loading}>
          {loading
            ? [56, 72, 64].map((w, i) => <span key={i} className="fact skeleton" style={{ width: w }} />)
            : facts.map((f, i) => (
                <span key={i} className={`fact ${f.kind}`} title={f.title}>
                  {FACT_ICON[f.kind]}
                  {f.label}
                </span>
              ))}
        </div>
      </div>
      <ConnectCard config={config} compact />
      <div className="starters" aria-busy={loading}>
        {loading
          ? [0, 1, 2, 3].map((i) => (
              <div key={i} className="starter skeleton" aria-hidden>
                <span className="sk-line w40" />
                <span className="sk-line w90" />
                <span className="sk-line w70" />
              </div>
            ))
          : starters.map((s) => (
              <button key={s.id} className={`starter ${s.id}`} data-source={ws?.data ? 'repo' : 'static'} onClick={() => onPick(s)} title={s.draft ? t('Opens in the composer for you to finish') : s.prompt}>
                <span className="starter-icon">{STARTER_ICON[s.id] ?? <FileSearch size={16} />}</span>
                <span className="starter-title">{s.title}</span>
                <span className="starter-text faint">{s.prompt.split('`').map((part, j) => (j % 2 ? <code key={j}>{part}</code> : part))}</span>
                {(s.detail || s.draft) && (
                  <span className="starter-foot">
                    {s.detail && <span className={`starter-detail ${isCommand(s) ? 'mono cmd' : ''}`}>{s.detail}</span>}
                    {s.draft && <span className="starter-detail draft">{t('Finish in composer')}</span>}
                  </span>
                )}
              </button>
            ))}
      </div>
    </div>
  )
}
