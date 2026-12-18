import { TASK_TOOL, type ChatItem } from '@ode/client'
import type { JobInfo } from '@ode/server'
import { memo, useCallback, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { getLocale } from '../i18n'
import { workMemberIds } from '../lib/work-team'
import type { Row } from '../lib/group'
import { PLAN_TOOL } from '../lib/plan-doc'
import { editsByFile, stepDiagLinks, type StepDiagLink } from '../lib/step-diag'
import { createStructuralKeyMemo, useCachedGroupRows } from '../lib/stream-memo'
import type { DiffMode } from './Diff'
import { ExploreGroup, StepEditsCtx, TodoRow } from './Tool'

export type ItemRenderer = (it: ChatItem, links?: ReadonlyMap<string, StepDiagLink>) => ReactNode

export interface ThreadRowDepCtx {
  cwd?: string
  repoDir?: string
  hasDetail: boolean
  sessionId?: string
  mode?: string
  busy: boolean
  diffMode: DiffMode
  readingId?: string
  readingStatus?: string
  reviews?: ReadonlyMap<string, { index: number; files: number }>
  forks?: ReadonlyMap<string, number | null>
  planLatest?: string
  planStamp?: string
  jobs?: readonly JobInfo[]
  helperByCall?: ReadonlyMap<string, string>
  helperFollowUps?: ReadonlyMap<string, readonly unknown[]>
  workMembers?: ReadonlySet<string>
  workStamp?: string
  rareStamp: string
}

let refSeq = 0
const refStamps = new WeakMap<object, number>()
function objStamp(v: unknown): number {
  if (!v || typeof v !== 'object') return 0
  let s = refStamps.get(v)
  if (!s) {
    s = ++refSeq
    refStamps.set(v, s)
  }
  return s
}

export function buildRowDepCtx(d: Record<string, any>): ThreadRowDepCtx {
  const { cwd, repoDir, detail, state, diffMode, readState, reviews, forks, planLatest, helperMap, config, client, experience, memory, structKey, stepRewindKey } = d
  return {
    cwd,
    repoDir,
    hasDetail: !!detail,
    sessionId: detail?.meta.id,
    mode: detail?.mode,
    busy: !!state.busy,
    diffMode,
    readingId: readState?.id,
    readingStatus: readState?.status,
    reviews,
    forks,
    planLatest,
    planStamp: String(objStamp(state.plan)),
    jobs: state.jobs,
    helperByCall: helperMap?.byCall,
    helperFollowUps: helperMap?.followUps,
    workMembers: workMemberIds(state.items, d.rowsAgents),
    workStamp: [objStamp(d.rowsAgents), state.turnControl?.state, objStamp(client), state.items.length, !!d.config?.workPreview, detail?.memory, detail?.meta.keepOutOfPastChats, !!d.onReviewBaseline, !!d.onReviewLesson, detail?.meta.id].join('|'),
    rareStamp: `${structKey ?? stepRewindKey ?? state.items.length}|${state.busy ? 1 : 0}|${cwd ?? ''}|${detail?.meta.id ?? ''}|${detail?.mode ?? ''}|${detail?.memory ?? ''}|${detail?.experience ?? ''}|${detail?.learningPending ? 1 : 0}|${objStamp(state.goal)}|${objStamp(state.goalChecks)}|${objStamp(config)}|${client ? 1 : 0}|${objStamp(experience)}|${objStamp(memory)}`,
  }
}

function toolDep(it: Extract<ChatItem, { kind: 'tool' }>, locale: string, ctx: ThreadRowDepCtx): string {
  if (it.name === 'Edit' || it.name === 'Write') return `${locale}|${ctx.cwd ?? ''}|${ctx.diffMode}`
  if (it.name === 'Bash') {
    const bg = it.input?.run_in_background && ctx.jobs?.length ? ctx.jobs.map((j) => `${j.id}:${j.status}`).join(',') : ''
    return `${locale}|${bg}`
  }
  if (it.name === 'WorkTeam') return `${locale}|${ctx.cwd ?? ''}|${ctx.workStamp}`
  if (it.name === TASK_TOOL) {
    const h = ctx.helperByCall?.get(it.id) ?? ''
    const f = ctx.helperFollowUps?.get(it.id)?.length ?? 0
    return `${locale}|${ctx.cwd ?? ''}|${ctx.repoDir ?? ''}|${ctx.diffMode}|${h}|${f}|${ctx.workMembers?.has(it.id) ? 1 : 0}`
  }
  if (it.name === PLAN_TOOL) {
    return `${locale}|${it.id === ctx.planLatest ? 1 : 0}|${ctx.planStamp ?? ''}|${ctx.mode ?? ''}|${ctx.busy ? 1 : 0}`
  }
  if (it.name === 'ExternalAgent') return `${locale}|${ctx.repoDir ?? ''}|${ctx.diffMode}`
  return `${locale}|${ctx.cwd ?? ''}`
}

/** Primitive per-row dependency stamp so `MemoThreadRow` stays constant across streaming deltas. */
export function rowDepFor(row: Row, locale: string, ctx: ThreadRowDepCtx): string {
  if (row.kind === 'todo') return locale
  if (row.kind === 'explore') return `${locale}|${ctx.cwd ?? ''}`
  const it = row.item
  switch (it.kind) {
    case 'user':
      return `${locale}|${ctx.hasDetail ? 1 : 0}|${ctx.busy ? 1 : 0}`
    case 'reasoning':
    case 'hook':
    case 'error':
    case 'compaction':
    case 'goal-step':
    case 'goal-verdict':
    case 'retry':
    case 'loop':
    case 'spend':
    case 'auto-continue':
      return locale
    case 'assistant': {
      const reading = ctx.readingId === it.id && ctx.readingStatus !== 'idle' ? (ctx.readingStatus ?? '') : ''
      const rev = ctx.reviews?.get(it.id)?.files ?? ''
      const fk = ctx.forks?.has(it.id) ? String(ctx.forks.get(it.id)) : ''
      return `${locale}|${ctx.busy ? 1 : 0}|${reading}|${rev}|${fk}`
    }
    case 'tool':
      return toolDep(it, locale, ctx)
    default:
      return `${locale}|${ctx.rareStamp}`
  }
}

export interface MemoThreadRowProps {
  row: Row
  dep: string
  cwd?: string
  stepLink?: StepDiagLink
  linksRef: RefObject<ReadonlyMap<string, StepDiagLink> | undefined>
  renderItemRef: RefObject<ItemRenderer>
  onOpenPlan: () => void
  onRowRenderRef?: RefObject<((rowId: string, kind: string) => void) | undefined>
}

export const MemoThreadRow = memo(function ThreadRowView({
  row,
  cwd,
  linksRef,
  renderItemRef,
  onOpenPlan,
  onRowRenderRef,
}: MemoThreadRowProps) {
  onRowRenderRef?.current?.(row.id, row.kind === 'item' ? row.item.kind : row.kind)
  if (row.kind === 'explore') return <ExploreGroup items={row.items} cwd={cwd} />
  if (row.kind === 'todo') return <TodoRow t={row.item} onOpen={onOpenPlan} />
  return <>{renderItemRef.current(row.item, linksRef.current)}</>
})

export interface ThreadRowListProps {
  substitutions?: ReadonlyMap<string, ReactNode>
  rows: readonly Row[]
  links?: ReadonlyMap<string, StepDiagLink>
  depCtx: ThreadRowDepCtx
  renderItem: ItemRenderer
  onOpenPlan: () => void
  onRowRender?: (rowId: string, kind: string) => void
}

export function ThreadRowList({ substitutions, rows, links, depCtx, renderItem, onOpenPlan, onRowRender }: ThreadRowListProps) {
  const locale = getLocale()
  const renderItemRef = useRef<ItemRenderer>(renderItem)
  renderItemRef.current = renderItem
  const linksRef = useRef<ReadonlyMap<string, StepDiagLink> | undefined>(links)
  linksRef.current = links
  const onRowRenderRef = useRef(onRowRender)
  onRowRenderRef.current = onRowRender
  const openPlanRef = useRef(onOpenPlan)
  openPlanRef.current = onOpenPlan
  const stableOpenPlan = useCallback(() => openPlanRef.current(), [])

  return (
    <>
      {rows.map((r) => substitutions?.has(r.id) ? substitutions.get(r.id) : (
        <MemoThreadRow
          key={r.id}
          row={r}
          dep={rowDepFor(r, locale, depCtx)}
          cwd={depCtx.cwd}
          stepLink={r.kind === 'item' && r.item.kind === 'tool' ? links?.get(r.item.id) : undefined}
          linksRef={linksRef}
          renderItemRef={renderItemRef}
          onOpenPlan={stableOpenPlan}
          onRowRenderRef={onRowRenderRef}
        />
      ))}
    </>
  )
}

export interface SubTranscriptRowsProps {
  items: ChatItem[]
  cwd?: string
  depCtx: ThreadRowDepCtx
  renderItem: ItemRenderer
  onOpenPlan: () => void
}

/** Memoized sub-transcript renderer for sub-agent cards and the Agents panel (`renderRowsInner`). */
export function SubTranscriptRows({ items, cwd, depCtx, renderItem, onOpenPlan }: SubTranscriptRowsProps) {
  const keyMemoRef = useRef(createStructuralKeyMemo())
  const subStructKey = keyMemoRef.current.keyOf(items)
  const links = useMemo(() => stepDiagLinks(items, cwd), [subStructKey, cwd])
  const stepEdits = useCallback((id: string) => editsByFile(links, id), [links])
  const rows = useCachedGroupRows(items, subStructKey)
  const list = (
    <ThreadRowList
      rows={rows}
      links={links}
      depCtx={{ ...depCtx, cwd }}
      renderItem={renderItem}
      onOpenPlan={onOpenPlan}
    />
  )
  return links.size ? <StepEditsCtx.Provider value={stepEdits}>{list}</StepEditsCtx.Provider> : list
}
