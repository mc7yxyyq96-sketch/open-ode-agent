// @ts-nocheck — mechanical extract of App.tsx chat item renderers; App.tsx stays the typed owner.
import { repeatedWorkError } from '../lib/work-team'
import { WorkTeamCard } from './WorkTeam'
import { SplitCard } from './Split'
/**
 * chat transcript item / row renderers (extracted from App.tsx, no behavior change).
 * `buildChatRenderers(d)` returns `{ renderItem, renderRows }`; App.tsx owns state and wires the deps bag.
 */
import { goalById, goalRunning, QUESTION_TOOL, TASK_TOOL, type ChatItem } from '@ode/client'
import { Fragment, type ReactNode } from 'react'
import {
  CircleAlert,
  FileDiff,
  GitFork,
} from 'lucide-react'
import { Md } from './Code'
import { LoopNote, RetryCard } from './Resilience'
import { SpendNote } from './SpendLimit'
import { TurnBudgetCard } from './TurnBudgetCard'
import { CompactionDivider } from './Compaction'
import { getLocale, t, tn } from '../i18n'
import { serverError } from '../lib/core-text'
import { RelayRow } from './VisionRelay'
import { relayLabel } from '../lib/vision-relay'
import { CommandCard, EditCard, GenericApproval, Thinking, ToolRow } from './Tool'
import type { StepDiagLink } from '../lib/step-diag'
import { buildRowDepCtx, SubTranscriptRows, type ThreadRowDepCtx } from './ThreadRows'
import { QuestionCard } from './Question'
import { PlanCard } from './PlanDoc'
import { planCard, PLAN_TOOL } from '../lib/plan-doc'
import { GoalCard, GoalStepDivider, GoalVerdictRow } from './Goal'
import { draftFromGoal, GOAL_VERDICT_TOOL } from '../lib/goal'
import { AgentCard } from './Agent'
import { FollowUpCards } from './ChildTalk'
import { HookNote } from './HooksView'
import { AutoContinueLine } from './Helpers'
import { SettingsNotice } from './SettingsNotice'
import { StepLimitNotice, stepLimitContinueText } from './StepLimitNotice'
import { RewindNotice } from './RewindNotice'
import { StepRewindProvider } from './StepRewind'
import { LearningSwitchedNote, MemoryRefreshedNote, MemorySuggestNote } from './Memory'
import { lastSwitchedId } from '../lib/learning-switch'
import { ExperienceNote, ExperienceRefreshedNote, ExperienceRetiredNote } from './Experience'
import { RegenerateButton, UserTurnRow } from './TurnActions'
import { TurnMark } from './FoldInk'

/** Structural bag: App passes closures/state; keep free of App's type machine. */
export type AppChatItemsDeps = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any
}

export type ChatRenderers = {
  renderItem: (it: ChatItem, links?: ReadonlyMap<string, StepDiagLink>) => ReactNode
  renderRows: (items: ChatItem[]) => ReactNode
  withStepRewind: (children: ReactNode) => ReactNode
  rowDepCtx: ThreadRowDepCtx
}

export function buildChatRenderers(d: AppChatItemsDeps): ChatRenderers {
  return buildChatRenderersImpl(d)
}

/** Impl takes `any` so the moved body type-checks without re-annotating every closure. */
function buildChatRenderersImpl(d: any): ChatRenderers {
  const {
    cwd,
    detail,
    state,
    setOverlay,
    forkAt,
    setDraft,
    composer,
    reviews,
    forks,
    client,
    diffMode,
    setDiffMode,
    onAnswer,
    setPanel,
    setNotice,
    openAgent,
    rowsAgents,
    openGoal,
    helperMap,
    planLatest,
    executePlan,
    setPlanCardVisible,
    answerQuestion,
    config,
    experience,
    approveExperience,
    undoRetiredExperience,
    memory,
    reloadMemory,
    setSessionMemory,
    chatLessonsRef,
    stepLinks,
    stepRewindKey,
    onRegenerate,
    onEditUser,
    loadGit,
    reloadChat,
  } = d

  const transcript = !!detail?.retryTranscript
  const rowDepCtx = buildRowDepCtx(d)

  function renderRowsInner(items: ChatItem[]) {
    return withStepRewind(<SubTranscriptRows items={items} cwd={cwd} depCtx={rowDepCtx} renderItem={renderItem} onOpenPlan={() => setPanel('plan')} />)
  }

  /** edit cards get 「回到这一步之前」 for steps the server still has (re-read after each turn / rewind / undo) */
  function withStepRewind(children: ReactNode) {
    if (transcript) return children
    const stepKey = stepRewindKey ?? `${state.items.length}:${state.items.filter((i: ChatItem) => i.kind === 'notice' && i.rewind?.undone).length}`
    return <StepRewindProvider client={client} sessionId={detail?.meta.id} refreshKey={stepKey} busy={!!state.busy} onOpen={(index, step) => setOverlay({ kind: 'rewind', index, step })}>{children}</StepRewindProvider>
  }

  function renderItem(it: ChatItem, links: ReadonlyMap<string, StepDiagLink> = stepLinks) {
    switch (it.kind) {
      case 'user':
        return (
          <UserTurnRow
            key={it.id}
            item={it}
            hasDetail={!!detail && !transcript}
            busy={!!state.busy}
            onRewind={(idx) => setOverlay({ kind: 'rewind', index: idx })}
            onFork={(idx) => void forkAt(idx)}
            onEditUser={onEditUser}
            onPrefillBlocked={(txt) => {
              setDraft(txt)
              requestAnimationFrame(() => composer.current?.focus())
            }}
          />
        )
      case 'hook':
        return <HookNote key={it.id} h={it} />
      case 'assistant':
        return (
          <div key={it.id} data-reply={it.id} className={`msg assistant ${it.streaming ? 'live' : ''} ${!transcript && forks.has(it.id) ? 'forkable' : ''}`}>
            <TurnMark author="assistant" />
            <Md text={it.text} live={it.streaming} />
            {!transcript && !it.streaming && !!it.text.trim() && (
              <span className="dl-reply-actions">
                <RegenerateButton items={state.items} replyId={it.id} busy={!!state.busy} onRegenerate={onRegenerate} />
              </span>
            )}
            {!transcript && reviews.has(it.id) && (
              <button className="review-chip" onClick={() => setOverlay({ kind: 'review', scope: 'turn', index: reviews.get(it.id)!.index })} title={t("Review this turn's changes and comment on lines")}>
                <FileDiff size={13} />
                <span>{tn(reviews.get(it.id)!.files, '{n} file changed', '{n} files changed')}</span>
                <span className="review-chip-cta">{t('Review')}</span>
              </button>
            )}
            {!transcript && forks.has(it.id) && (
              <button
                className="branch-btn"
                onClick={() => void forkAt(forks.get(it.id) ?? undefined)}
                title={forks.get(it.id) === null ? t('Copy the whole conversation into a new session') : t('New session that ends with this answer')}
                aria-label={t('Branch from this answer')}
              >
                <GitFork size={12} /> {t('Branch from here')}
              </button>
            )}
          </div>
        )
      case 'reasoning':
        return <Thinking key={it.id} item={it} />
      case 'tool':
        if (it.name === GOAL_VERDICT_TOOL && it.status !== 'error' && it.status !== 'denied') return null
        if (it.name === 'WorkTeam' && it.status !== 'awaiting') return <WorkTeamCard key={JSON.stringify([detail?.meta.id, cwd, it.id])}
          previewSid={config?.workPreview && detail?.memory !== false && !detail?.meta.keepOutOfPastChats && !transcript ? detail?.meta.id : undefined}
          item={it} items={state.items} rows={rowsAgents ?? []} paused={state.turnControl?.state === 'paused'} client={client} cwd={cwd} onOpen={openAgent} onReviewLesson={d.onReviewLesson} onReviewBaseline={d.onReviewBaseline} />
        if (it.name === TASK_TOOL && rowDepCtx.workMembers?.has(it.id) && !helperMap.followUps.get(it.id)?.length) return null
        if (it.name === 'Split' && it.status !== 'awaiting') return <SplitCard key={JSON.stringify([detail?.meta.id, cwd, it.id])} item={it} client={client} cwd={cwd} onNotice={setNotice} onGitChanged={() => cwd && loadGit?.(cwd)} />
        if (it.name === TASK_TOOL && (it.agent || it.input?.subagent_type))
          return (
            <Fragment key={it.id}>
              <AgentCard t={it} renderSteps={renderRowsInner} onOpen={openAgent} helperId={helperMap.byCall.get(it.id)} />
              <FollowUpCards list={helperMap.followUps.get(it.id)} onOpen={openAgent} /> {}
            </Fragment>
          )
        if (it.name === PLAN_TOOL && it.status !== 'error' && it.status !== 'denied')
          return (
            <PlanCard
              key={it.id}
              t={it}
              info={planCard(it, { latestId: planLatest, plan: state.plan, mode: detail?.mode, busy: state.busy })}
              plan={state.plan}
              busy={state.busy}
              onExecute={(m) => void executePlan(m)}
              onKeepPlanning={() => composer.current?.focus()}
              onVisible={it.id === planLatest ? setPlanCardVisible : undefined}
            />
          )
        if (it.name === QUESTION_TOOL && it.question?.questions.length)
          return <QuestionCard key={it.id} t={it} onAnswer={(r) => answerQuestion(it, r)} />
        if (it.name === 'Edit' || it.name === 'Write') return <EditCard key={it.id} t={it} cwd={cwd} mode={diffMode} setMode={setDiffMode} onAnswer={onAnswer(it)} step={links.get(it.id)} />
        if (it.name === 'Bash') return <CommandCard key={it.id} t={it} onAnswer={onAnswer(it)} jobs={state.jobs} />
        if (it.status === 'awaiting') return <GenericApproval key={it.id} t={it} cwd={cwd} onAnswer={onAnswer(it)} />
        return <ToolRow key={it.id} t={it} cwd={cwd} step={links.get(it.id)} />
      case 'error':
        if (repeatedWorkError(state.items, it)) return null
        return (
          <div key={it.id} className="msg error" role="alert">
            <CircleAlert size={15} /> <span>{serverError(it.text)}</span>
          </div>
        )
      case 'compaction':
        return <CompactionDivider key={it.id} item={it} />
      case 'goal':
        if (state.goal?.id === it.goalId) return <GoalCard key={it.id} goal={state.goal} checks={state.goalChecks} busy={state.busy} onRunAgain={detail?.mode === 'plan' ? undefined : () => openGoal()} />
        {
          const past = goalById(state, it.goalId)
          return past ? <GoalCard key={it.id} goal={past} busy={state.busy} past onRunAgain={detail?.mode === 'plan' || goalRunning(state.goal) ? undefined : () => setOverlay({ kind: 'goal', draft: draftFromGoal(past) })} /> : null
        }
      case 'goal-step':
        return <GoalStepDivider key={it.id} round={it.round} maxRounds={it.maxRounds} phase={it.phase} failures={it.failures} />
      case 'goal-verdict':
        return <GoalVerdictRow key={it.id} round={it.round} criteria={it.criteria} />
      case 'retry':
        return <RetryCard key={it.id} item={it} />
      case 'relay':
        return <RelayRow key={it.id} item={it} label={(id) => relayLabel(id, config?.providers ?? [])} />
      case 'loop':
        return <LoopNote key={it.id} item={it} />
      case 'spend':
        return <SpendNote key={it.id} item={it} onOpenUsage={() => setOverlay({ kind: 'usage' })} />
      case 'turn-budget':
        return <TurnBudgetCard key={it.id} item={it} client={client} sessionId={detail?.meta.id} onOpenUsage={() => setOverlay({ kind: 'usage' })} />
      case 'experience':
        return <ExperienceNote key={it.id} items={it.items} data={experience} onApprove={approveExperience} onOpen={() => setOverlay({ kind: 'memory', tab: 'experience' })} />
      case 'experience-retired':
        return <ExperienceRetiredNote key={it.id} items={it.items} data={experience} onUndo={undoRetiredExperience} onOpen={() => setOverlay({ kind: 'memory', tab: 'experience' })} />
      case 'experience-refreshed':
        return <ExperienceRefreshedNote key={it.id} items={it.items} data={experience} onUndo={undoRetiredExperience} onOpen={() => setOverlay({ kind: 'memory', tab: 'experience' })} />
      case 'memory-refreshed':
        return <MemoryRefreshedNote key={it.id} items={it.items} data={memory} client={client} onChanged={reloadMemory} onOpen={() => setOverlay({ kind: 'memory', tab: 'memories' })} />
      case 'learning-switched':
        return (
          <LearningSwitchedNote
            key={it.id}
            item={it}
            now={detail ? { memory: detail.memory ?? memory?.enabled, experience: detail.experience, busy: state.busy, learningPending: detail.learningPending } : undefined}
            last={it.id === lastSwitchedId(state.items)}
            onSet={async (part, on) => {
              if (!detail) return
              if (part === 'memory') await setSessionMemory(memory && on === memory.enabled ? null : on)
              else await chatLessonsRef.current(detail.meta.id, on)
            }}
            onOpen={(part) => setOverlay({ kind: 'memory', tab: part === 'memory' ? 'memories' : 'experience' })}
          />
        )
      case 'memory':
        return client ? <MemorySuggestNote key={it.id} items={it.items} data={memory} client={client} onChanged={reloadMemory} onOpen={() => setOverlay({ kind: 'memory', tab: 'memories' })} /> : null
      case 'auto-continue':
        return <AutoContinueLine key={it.id} item={it} />
      case 'notice':
        if (it.settings) return <SettingsNotice key={it.id} change={it.settings} providers={config?.providers ?? []} />
        if (it.rewind) return <RewindNotice key={it.id} info={it.rewind} client={client} sessionId={detail?.meta.id} cwd={cwd} busy={!!state.busy} onDone={(r) => (cwd && loadGit?.(cwd), r.chat === 'restored' || r.chat === 'cut' ? reloadChat?.() : undefined)} />
        if (it.resume && !transcript) return <StepLimitNotice key={it.id} id={it.id} steps={it.resume.steps} items={state.items} busy={!!state.busy} onContinue={() => void d.send(stepLimitContinueText())} />
        if (it.text === 'Stopped by you.' && repeatedWorkError(state.items, it)) return null
        return (
          <div key={it.id} className="notice">
            {it.text === 'Stopped by you.' && getLocale() === 'zh-CN' ? '已按你的要求停止。' : it.text}
          </div>
        )
    }
  }

  return { renderItem, renderRows: renderRowsInner, withStepRewind, rowDepCtx }
}
