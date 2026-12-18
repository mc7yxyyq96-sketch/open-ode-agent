import { useCallback, useContext, useMemo } from 'react'
import { InspectFold, SelectedFold } from '../lib/fold-inspector'
import { splitTasks } from '../lib/split-retries'
import type { ChatItem } from '@ode/client'
import { ArrowUpRight, Bot, Check, ChevronRight, CircleAlert, CircleSlash, Clock3, Terminal, UsersRound, Wrench } from 'lucide-react'
import { t, tn } from '../i18n'
import { useLocale } from '../i18n/react'
import { agentsSummary, shortModel, STATE_LABEL, type AgentRow } from '../lib/agents'
import { foldTeam, type FoldLink, type FoldMember, type TeamProgress } from '../lib/fold-team'
import { maskText } from '../lib/mask'
import { ROLE_ICON, ROLE_NAME, roleName } from './Agent'
import { FoldSprite } from './FoldSprite'
import './fold-team.css'

type Props = {
  rows: AgentRow[]
  progress?: TeamProgress
  highlight?: readonly string[]
  items?: ChatItem[]
  selected?: string | null
  onOpen: (id: string) => void
  onAll: () => void
}

const hues = ['blue', 'green', 'orange'] as const
const stateIcons = { awaiting: Clock3, done: Check, failed: CircleAlert, interrupted: CircleSlash }
const empty: ChatItem[] = []

function label({ role }: AgentRow) {
  return Object.hasOwn(ROLE_NAME, role) ? roleName(role) : role || t('Sub-agent')
}

/** Dotted folds run between the sprite positions, behind the content of the paper. */
function Threads({ links, pair }: { links: FoldLink[]; pair: boolean }) {
  if (!links.length) return null
  const height = pair ? 45 : 21
  const paths = [
    `M25 ${height} C42 ${height - 12},58 ${height - 12},75 ${height}`,
    'M25 21 Q50 21,49 40 T50 71',
    'M75 21 Q50 21,51 40 T50 71',
  ]
  return (
    <svg className="fold-team-threads" viewBox="0 0 100 100" preserveAspectRatio="none" fill="none" aria-hidden="true">
      {links.map(({ from, to, kind, active }) => (
        <path key={`${from}-${to}`} d={paths[from + to - 1]} data-kind={kind} data-flow={active ? from < to ? 'forward' : 'reverse' : 'still'} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

function Workspace({ member, index }: { member: FoldMember; index: number }) {
  const { row, tool } = member
  const desk = /^(bash|shell|terminal|exec|runcommand|powershell)$/i.test(tool ?? '') || (!tool && /^(build|test|trace|reverse)$/.test(row.role))
    ? 'terminal'
    : /^(browser|web|search|fetch)/i.test(tool ?? '') || /^(explore|research|map)$/.test(row.role) ? 'browser' : 'page'
  const Icon = Object.hasOwn(ROLE_ICON, row.role) ? ROLE_ICON[row.role] : Bot
  return (
    <span className="fold-team-scene" aria-hidden="true">
      <span className="fold-team-light" />
      <span className="fold-team-paper"><FoldSprite color={hues[index]} size={100} active={row.state === 'running'} /></span>
      <span className="fold-team-desk" data-desk={desk}>
        {desk === 'terminal' ? <Terminal /> : <Icon />}
        <span />
      </span>
    </span>
  )
}

function Member({ member, index, selected, onOpen, related }: Pick<Props, 'selected' | 'onOpen'> & { member: FoldMember; index?: number; related?: boolean }) {
  const { row, tool, after, parents } = member
  const role = label(row)
  const status = STATE_LABEL[row.state]
  const Status = row.state === 'running' ? null : stateIcons[row.state]
  const activity = tool || (row.steps ? tn(row.steps, '{n} tool call', '{n} tool calls') : '')
  const context = after.length ? t('after {deps}', { deps: after.map(label).join(', ') }) : ''
  const model = maskText(shortModel(row.model) ?? '')
  const details = [...parents.map(label), role, model, row.description, status, activity, context].filter(Boolean).join(' · ')
  return (
    <button
      className="fold-team-member"
      type="button"
      data-agent-id={row.id}
      data-reader={related || undefined}
      data-tone={index === undefined ? undefined : hues[index]}
      data-state={row.state}
      aria-current={row.id === selected ? 'true' : undefined}
      aria-label={details}
      title={details}
      onClick={() => onOpen(row.id)}
    >
      {index === undefined ? <FoldSprite size={30} color="lilac" /> : <Workspace member={member} index={index} />}
      <span className="fold-team-caption">
        <strong>{role}</strong>
        {row.description && <span className="fold-team-job" dir="auto">{row.description}</span>}
        {model && index !== undefined && <bdi className="fold-team-model mono">{model}</bdi>}
      </span>
      <span className="fold-team-status">
        <span>{Status ? <Status size={13} aria-hidden="true" /> : <i aria-hidden="true" />}{status}</span>
        {activity && <span className="fold-team-activity" title={activity}>
          {tool || <><Wrench size={12} aria-hidden="true" />{row.steps}</>}
        </span>}
      </span>
      <ArrowUpRight className="fold-team-open" size={14} aria-hidden="true" />
    </button>
  )
}

export function FoldTeam({ rows, items = empty, onOpen: openChild, selected: selection, onAll, progress, highlight }: Props) {
  const inspect = useContext(InspectFold)
  const picked = useContext(SelectedFold)
  const selected = picked ? rows.find(row => row.toolCallId === picked.task)?.id : selection
  const onOpen = useCallback((id: string) => {
    const row = rows.find(r => r.id === id)
    const task = row?.toolCallId
    if (inspect && task && !row.parentAgentId && row.live !== 'helper') {
      const parent = items.find(t => t.kind === 'tool' && (t.name === 'Split' || t.name === 'WorkTeam') && splitTasks(t).some(s => s.id === task))
      if (parent) return inspect({ team: parent.id, task })
    }
    openChild(id)
  }, [openChild, rows, items, inspect])
  const { locale } = useLocale()
  const { members, rest, links } = useMemo(() => foldTeam(rows, items), [rows, items])
  // Reuse the illustrated leaves during unrelated text deltas in the main conversation.
  const cards = useMemo(() => ({
    stage: members.map((member, index) => <Member key={member.row.id} member={member} index={index} onOpen={onOpen} selected={selected} related={highlight?.includes(member.row.id)} />),
    stack: rest.map((member) => <Member key={member.row.id} member={member} onOpen={onOpen} selected={selected} related={highlight?.includes(member.row.id)} />),
  }), [members, rest, onOpen, selected, locale, highlight])
  if (!members.length) return null
  const summary = progress === 'incomplete' ? t('Incomplete team analysis')
    : progress === 'reading' ? t('Independent reviews in progress')
    : progress === 'checking' ? t('Checking both reports')
    : progress === 'reported' ? t('All three reports received')
    : agentsSummary(rows).text
  return (
    <section className="fold-team" data-testid="fold-team" aria-label={t('Sub-agents')}>
      <div className="fold-team-stage" data-count={members.length}>
        <Threads links={links} pair={members.length === 2} />
        {cards.stage}
      </div>
      <div className="fold-team-pocket">
        <button className="fold-team-all" type="button" onClick={onAll} title={t('All sub-agents')}>
          <UsersRound size={17} aria-hidden="true" />
          <span aria-live="polite" aria-atomic="true">
            {summary.split(' · ').map((part, i, all) => <bdi key={part}>{part}{i < all.length - 1 ? ' · ' : ''}</bdi>)}
          </span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        {rest.length > 0 && <div className="fold-team-stack">
          {cards.stack}
        </div>}
      </div>
    </section>
  )
}
