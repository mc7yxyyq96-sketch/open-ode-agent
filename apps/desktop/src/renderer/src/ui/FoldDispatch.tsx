import type { AgentClient, ChatItem } from '@ode/client'
import { parseWorkResult } from '@ode/core/work-memory'
import type { RoleSummary, SendBody } from '@ode/server'
import { ArrowRight, GitCommitHorizontal, Plus, Settings2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useLocale } from '../i18n/react'
import { roles as councilRoles } from '../lib/work-council'
import { maskText } from '../lib/mask'
import { isConnectionId, type PickerProvider } from '../lib/model-picker'
import { FOLLOW_MAIN, isUsable, modelText } from '../lib/role-models'
import { roleName } from './Agent'
import { FoldSprite } from './FoldSprite'
import { WorkOptions, type WorkOptionsProps } from './WorkOptions'
import './fold-dispatch.css'

export type DispatchProfile = NonNullable<SendBody['team']>
type Props = {
  dynamic?: boolean
  develop?: boolean
  work?: boolean
  mode?: WorkOptionsProps['mode']
  resume?: WorkOptionsProps['resume']
  history?: WorkOptionsProps['history']
  research?: WorkOptionsProps['research']
  long?: WorkOptionsProps['long']
  developHead?: string | null
  onRefreshGit?(): void
  locked?: boolean
  providers?: PickerProvider[]
  profile: DispatchProfile
  onProfile(p: DispatchProfile): void
  onClose(): void
  onModels(): void
  onReady(value: boolean): void
  client: AgentClient
  cwd: string
  model: string
  editing?: boolean
  blocked?: string
}

const team = ['analyst', 'challenger', 'verifier'] as const
const councilHues = [councilRoles.propose[2], councilRoles.challenge[2], councilRoles.audit[2], 'lilac'] as const
const hues = ['blue', 'green', 'orange', 'lilac'] as const

// Like modelResolver, an unqualified model id belongs to the current provider.
// A slash may also be part of a local model id, e.g. org/model.
function configuredModel(role: RoleSummary | undefined, main: string) {
  if (role?.source !== 'builtin') return ''
  const pick = role.pinned || role.model
  if (!pick || pick === FOLLOW_MAIN) return main
  const prefix = pick.split('/')[0]!
  if (pick.includes('/') && (isConnectionId(prefix) || ['deepseek', 'openai', 'anthropic', 'mock'].includes(prefix))) {
    return pick.endsWith('/') ? '' : pick
  }
  return main.includes('/') ? main.slice(0, main.indexOf('/') + 1) + pick : ''
}

type Snapshot = { cwd: string; client: AgentClient; roles?: RoleSummary[] }

// The engine re-checks the original receipt. Never submit a client copy of a title, summary or report.
export function latestWorkResult(items: readonly ChatItem[], sid: string) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'tool' || item.name !== 'WorkTeam' || item.status !== 'done' || item.isError || !item.id || !item.output) continue
    const result = parseWorkResult(item.output, sid, item.id)
    if (result) return { id: item.id, title: maskText(result.title) }
  }
}

export function FoldDispatch({ dynamic, develop, work, mode, resume, history, research, long, developHead, onRefreshGit, locked, providers, profile, onProfile, onClose, onModels, onReady, client, cwd, model, editing, blocked }: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const coding = profile === 'develop'
  const general = profile === 'work'
  const quick = general && mode?.choice === 'quick'
  const council = general && mode?.choice === 'council'
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let current = true
    setSnapshot(undefined)
    async function load() {
      try {
        const info = await client.roles(cwd)
        if (current) setSnapshot({ cwd, client, roles: Array.isArray(info?.roles) ? info.roles : undefined })
      } catch {
        if (current) setSnapshot({ cwd, client })
      }
    }
    if (!editing) void load()
    return () => { current = false }
  }, [client, cwd, editing, retry])

  // Detect a workspace switch in render, before the previous request's effect is cleaned up.
  const here = !editing && snapshot?.client === client && snapshot.cwd === cwd ? snapshot : undefined
  const roles = (coding ? ['build'] : team).map((name) => here?.roles?.find((r) => r.name === name))
  const workers = roles.map((role) => configuredModel(role, model))
  const models = coding ? [model, workers[0], model, workers[0]] : quick ? [workers[0], model] : [...workers, model]
  const problem = !here ? '' : !here.roles
    ? (zh ? '无法读取团队配置。' : 'Could not load the team settings.')
    : roles.some((r) => !r || r.source !== 'builtin')
      ? (zh ? '协作需要内置角色，请检查角色是否缺失或被替换。' : 'A required built-in role is missing or has been replaced.')
      : models.some((id) => !id || !id.includes('/') || id.endsWith('/'))
        ? (zh ? '请先选择可识别的模型。' : 'Choose a model for each role.')
        : (coding || general) && providers?.length && models.some((id) => id && !isUsable(providers, id))
          ? general ? (zh ? '协作模型不可用，请检查模型配置或连接。' : 'A team model is unavailable. Check model settings and connections.')
            : (zh ? '开发模型不可用，请检查模型配置或连接。' : 'A development model is unavailable. Check model settings and connections.')
          : ''
  const unsupported = (coding && !develop) || (general && !work) || (profile === 'dynamic' && !dynamic)
  const unavailable = unsupported ? (zh ? '当前服务不支持这个协作方式，请重新选择。' : 'This mode is unavailable on this server. Choose another mode.')
    : coding && developHead === null ? (zh ? '请在至少提交过一次的 Git 项目中启动自主开发。' : 'Open a Git project with at least one commit to start development.')
    : undefined
  const ready = !!here && !problem && !unavailable && (!coding || !!developHead)
  useLayoutEffect(() => {
    onReady(ready)
    return () => onReady(false)
  }, [ready, onReady])

  const settings = zh ? '模型配置' : 'Model settings'
  const close = zh ? '取消本次协作' : 'Cancel team for this message'
  const names = coding
    ? (zh ? ['拆分任务', '并行开发', '调整分工', '按需接力'] : ['Plan', 'Build', 'Replan', 'Handoff'])
    : quick ? (zh ? ['并行读取', '直接汇总'] : ['Read files', 'Summarize'])
    : council ? (zh ? ['提出方案', '独立质询', '审核草案', '修订交付'] : ['Propose', 'Challenge', 'Audit draft', 'Deliver'])
    : general
      ? (zh ? ['并行调查', '按需补查', '复核结论', '汇总交付'] : ['Research', 'Follow-up', 'Review', 'Deliver'])
    : profile === 'dynamic'
      ? (zh ? ['分析 ×1–2', '独立核查', '交叉复核', '主模型汇总'] : ['Analysis ×1–2', 'Challenge', 'Review', 'Synthesis'])
      : [...team.map(roleName), zh ? '主模型汇总' : 'Synthesis']
  const choices: DispatchProfile[] = []
  if (dynamic) choices.push('dynamic')
  if (work) choices.push('work')
  choices.push('brief', 'code')
  if (develop) choices.push('develop')
  const modelLabel = (id?: string) => maskText(modelText(providers ?? [], id) || (!here ? '…' : (zh ? '未知' : 'Unknown')))
  const shared = (coding || general) && !problem && here && models.every((id) => id === model) ? modelLabel(model) : undefined
  const labels = zh
    ? { dynamic: '智能分工', work: '综合任务', brief: '材料分析', code: '代码审查', develop: '自主开发' }
    : { dynamic: 'Auto split', work: 'General task', brief: 'Brief', code: 'Code review', develop: 'Develop' }
  return (
    <section className="fold-dispatch" aria-label={zh ? '本次协作' : 'Team for this message'}>
      <div className="fd-head">
        <div className="fd-choice" role="group" aria-label={zh ? '协作方式' : 'Team mode'}>
          {choices.map((p) => (
            <button type="button" key={p} data-team={p} disabled={locked} aria-pressed={profile === p} onClick={() => onProfile(p)}>
              {labels[p]}
            </button>
          ))}
        </div>
        {shared && <bdi className="fd-shared" title={shared}>{shared}</bdi>}
        <button type="button" className="fd-models" disabled={locked} onClick={onModels} aria-label={settings} title={settings}>
          <Settings2 size={14} aria-hidden="true" /><span>{settings}</span>
        </button>
        <button type="button" disabled={locked} onClick={onClose} aria-label={close} title={close}><X size={15} aria-hidden="true" /></button>
      </div>
      <div className="fd-flow" data-quick={quick} data-shared={!!shared} aria-label={zh ? '配置的模型' : 'Configured models'} role="group" aria-busy={!here}>
        {names.map((name, i) => {
          const label = modelLabel(models[i])
          const split = label.indexOf('/') + 1
          return (
            <div className="fd-stage" key={i}>
              {i === 1 && (council || (!coding && !general)) ? <Plus size={13} aria-label={zh ? '并行' : 'in parallel'} /> : i > 0 && <ArrowRight size={14} aria-label={zh ? '然后' : 'then'} />}
              <div className="fd-role" title={name + ' · ' + label}>
                <FoldSprite color={coding ? (i % 2 ? 'green' : 'lilac') : council ? councilHues[i] : hues[i]} size={30} />
                <strong>{name}</strong>
                {!shared && <bdi>{label.slice(0, split)}<wbr />{label.slice(split)}</bdi>}
              </div>
            </div>
          )
        })}
      </div>
      <div className="fd-hint" role="status">
        {(unavailable || problem || blocked) ? <span className="fd-warning">{unavailable || problem || blocked}</span>
          : !here ? (zh ? '正在读取模型配置…' : 'Loading model settings…')
          : quick ? <span data-testid="work-quick-hint">{zh ? '本轮仅查本地文件与表格，不检索网页、不沿用历史，不单独复核或写文件。'
            : 'Read local files and tables in one round. No web, prior work, independent review or file export.'}</span>
          : council ? <span data-testid="work-council-hint">
            {zh ? '需本地文件或表格。有异议先回查，草案通过验收后再确认导出。' : 'Requires local files or tables. Recheck objections and audit the draft before requesting export. '}
            {long?.checked && (long.manual || research?.checked
              ? zh ? '重启后不会自动恢复。' : 'No automatic recovery after restart. '
              : zh ? '会审前中断的本地任务可在启动后 24 小时内自动恢复一次。' : 'Eligible local tasks can resume once within 24 hours of starting, before council review. ')}
            {zh ? '联网需逐次确认。' : 'Approve each web action. '}
            {zh ? '可能额外计费。' : 'Extra charges may apply.'}
          </span>
          : general && long?.checked ? <span data-testid="work-long-hint">
            {zh ? '按需增减成员，最多 3 人并行、共 16 项任务。' : 'The team adjusts each round, with up to 3 workers at once and 16 tasks in total. '}
            {long.manual || research?.checked
              ? zh ? '这次任务不会在重启后自动恢复。' : 'This run won’t resume automatically after a restart. '
              : zh ? '本地任务异常中断后，符合条件时可在启动任务的 24 小时内自动恢复一次。' : 'After a crash, eligible local work can resume once within 24 hours of starting the task. '}
            {zh ? '浏览器、联网和导出逐次确认，可能额外计费。' : 'Approve each browser, network and export action. Extra charges may apply.'}
          </span>
          : general && research?.checked ? (zh ? '智能体可以拟定搜索词、查找网页并跟进链接。每次搜索、访问和导出均需确认，可能额外计费。'
            : 'Agents may propose web searches and follow links. Each search, visit and export needs your approval. Extra charges may apply.')
          : general ? (zh ? '并行核对文档、表格和公开 HTTPS 页面。使用浏览器、联网及导出 Word、Excel、PDF 或幻灯片需逐次确认。模型可能额外计费。'
            : 'Check files, tables or public HTTPS links. Approve each local HTML inspection, web request and Word, Excel, PDF or PowerPoint export. Extra charges may apply.')
          : coding && !developHead ? (zh ? '正在检查 Git 项目…' : 'Checking the Git project…')
          : coding ? <>
            <span className="fd-commit" title={zh ? '开发起点，不含未提交的改动' : 'Starting commit, excluding uncommitted changes'}>
              <GitCommitHorizontal size={14} aria-hidden="true" /><bdi>{developHead}</bdi>
            </span>
            {zh ? '2–3 名成员在独立工作树并行开发，按需接力，最多 6 项任务。独立验收后由你确认合并。可能额外计费。'
              : '2–3 builders start in separate Git worktrees. The lead adjusts assignments for up to 6 tasks. You approve the merge after independent tests. Extra charges may apply.'}
          </>
            : profile === 'dynamic' ? (zh ? '主模型分出 2–3 项只读任务，收齐报告后再复核。成员将收到本条文字和材料，可能额外计费。'
              : 'The model splits your message into 2–3 read-only tasks followed by review. Members receive this message and materials. Extra charges may apply.')
            : zh ? '本次协作只读。发送后，三位成员将收到本条文字和附加材料，可能产生额外费用。'
              : 'Send this message and materials to three read-only agents for one turn. Extra charges may apply.'}
        {coding && !unsupported && developHead === null && onRefreshGit
          ? <button type="button" disabled={locked} onClick={onRefreshGit}>{zh ? '重新检查' : 'Check again'}</button>
          : !unavailable && problem && <button type="button" disabled={locked} onClick={() => setRetry((v) => v + 1)}>{zh ? '重试' : 'Retry'}</button>}
      </div>
      {general && work && <WorkOptions key={JSON.stringify([cwd, history?.sid])} client={client} locked={locked}
        mode={mode} {...(!quick && { resume, history, research, long })} />}
    </section>
  )
}
