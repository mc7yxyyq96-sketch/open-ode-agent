// Settings → Sub-agents: choose the model each sub-agent role runs on, or let it follow the main model.
import type { AgentClient } from '@ode/client'
import type { RoleSummary } from '@ode/server'
import { Check, ChevronDown, CircleAlert, Network, RotateCcw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import { t as tr, tmap } from '../i18n'
import { tj, useLocale } from '../i18n/react'
import { useFold } from '../lib/fold-mode'
import { maskText } from '../lib/mask'
import { FoldSprite } from './FoldSprite'
import type { PickerProvider } from '../lib/model-picker'
import { modelText, pinnedCount, roleModelGroups, roleModelSummary, roleModelValue, valueToPin } from '../lib/role-models'
import { roleName } from './Agent'
import { RoleBadge } from './Agents'
import { Spinner } from './Tool'
import { RelayCard } from './VisionRelay'
import { serverError } from '../lib/core-text'
import './fold-model-sheets.css'

export interface RoleModelsProps {
  client: AgentClient
  /** workspace whose roles (built-in, user, project, plugin) are listed */
  cwd: string
  providers: PickerProvider[]
  /** the main session's model, "provider/model" */
  mainModel?: string
  home?: string
  /** the vision relay changed (the open session's detail is stale) */
  onRelayChange?(): void
  onClose(): void
}

const SOURCE: Record<string, string> = tmap({ builtin: 'Built-in', user: 'Yours', project: 'Project', plugin: 'Plugin' })

const team = ['analyst', 'challenger', 'verifier']
const tints = ['blue', 'green', 'orange'] as const
const descriptions = new Map([
  ['analyst', '从材料与代码中提取证据，形成初步结论。'],
  ['challenger', '核对前提，寻找反例、备选方案与边界情况。'],
  ['verifier', '对照原始材料复核结论，标出尚未解决的分歧。'],
  ['explore', '只读检索文件、符号、调用位置与代码约定。'],
  ['review', '检查代码缺陷、安全问题与遗漏的测试。'],
  ['research', '查阅本地文档与依赖，使用已连接的 MCP 工具调研。'],
  ['test', '编写或修复测试，运行后报告结果和所用命令。'],
  ['build', '修改文件，运行构建和测试，汇总变更。'],
  ['map', '梳理模块、入口、数据流与依赖关系。'],
  ['trace', '追溯错误和数据流，定位根因，保留原有代码。'],
  ['reverse', '分析未知的文件格式、协议或程序行为。'],
])

function foldRole(role: RoleSummary) {
  return role.source === 'builtin' ? team.indexOf(role.name) : -1
}

function keepInDialog(e: ReactKey<HTMLDivElement>) {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, summary')].filter((el) => !el.closest('[hidden]'))
  const first = stops[0], last = stops[stops.length - 1]
  if (first && last && (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
    e.preventDefault()
    const next = e.shiftKey ? last : first
    next.focus()
  }
}

export function RoleModelsPage({ client, cwd, providers, mainModel, home, onRelayChange, onClose }: RoleModelsProps) {
  const fold = useFold()
  const zh = useLocale().locale === 'zh-CN'
  const [query, filter] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [resetting, setResetting] = useState(false)
  const [roles, setRoles] = useState<RoleSummary[]>()
  const [file, setFile] = useState<string>()
  const [relay, setRelay] = useState<{ user?: string; workspace?: string }>({})
  const [busy, setBusy] = useState<string>()
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    const n = ++request.current
    setError(undefined)
    try {
      const r = await client.roles(cwd)
      if (n !== request.current) return false
      setRoles(r.roles)
      setFile(r.settingsFile)
      setRelay({ user: r.userVisionRelay, workspace: r.visionRelay })
      return true
    } catch (e: any) {
      if (n === request.current) setError(maskText(serverError(e.message)))
      return false
    }
  }, [client, cwd])
  useEffect(() => {
    setRoles(undefined)
    void load()
    return () => { request.current++ }
  }, [load])
  useEffect(() => {
    if (!fold) return
    const previous = document.activeElement
    search.current?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [fold])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (fold && query) {
        e.preventDefault()
        filter('')
        search.current?.focus()
      } else onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose, fold, query])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(undefined), 3500)
    return () => clearTimeout(t)
  }, [note])

  async function choose(r: RoleSummary, value: string) {
    setNote(undefined)
    setBusy(r.name)
    setError(undefined)
    try {
      const pin = valueToPin(value)
      await client.setRoleModel(r.name, pin)
      if (!(await load())) return
      setNote(pin === 'inherit' ? tr('{role} now follows the main model', { role: roleName(r.name) }) : pin ? tr('{role} now runs on {model}', { role: roleName(r.name), model: modelText(providers, pin) }) : tr('{role} is back on its default', { role: roleName(r.name) }))
    } catch (e: any) {
      setError(maskText(serverError(e.message)))
    } finally {
      setBusy(undefined)
    }
  }
  async function resetAll() {
    setNote(undefined)
    setError(undefined)
    setResetting(true)
    const failed: string[] = []
    try {
      for (const role of roles ?? []) {
        if (!role.pinned) continue
        try { await client.setRoleModel(role.name, null) }
        catch { failed.push(roleName(role.name)) }
      }
      if (!(await load())) return
      if (failed.length) setError((zh ? '未能重置 ' : 'Could not reset ') + failed.join(zh ? '、' : ', '))
      else setNote(tr('Every role is back on its default'))
    } finally {
      setResetting(false)
    }
  }
  const shownFile = file && home && file.startsWith(home) ? '~' + file.slice(home.length) : file
  const anyPinned = roles?.some((r) => r.pinned)
  const description = (r: RoleSummary) => fold && zh && r.source === 'builtin' ? descriptions.get(r.name) ?? r.description : r.description
  const needle = fold ? query.trim().toLowerCase() : ''
  const shown = fold ? roles?.filter((r) => !needle || [r.name, roleName(r.name), description(r), roleModelSummary(providers, r, mainModel).text, r.plugin].join(' ').toLowerCase().includes(needle))
    .sort((a, b) => Number(foldRole(b) >= 0) - Number(foldRole(a) >= 0)) : roles
  const searchLabel = zh ? '搜索角色或模型' : 'Search roles or models'
  const main = maskText(modelText(providers, mainModel) || tr('Not chosen yet'))
  const relayVisible = !needle || [tr('Vision relay'), tr('Images'), modelText(providers, relay.user), modelText(providers, relay.workspace)].join(' ').toLowerCase().includes(needle)
  const info = tj('Saved in {file} under {models} and {relay}, for every workspace. Applies from the next Task call; sub-agents already running keep their model. Each chat keeps its own main model.', {
    file: <span className="mono">{shownFile ?? '~/.ode/settings.json'}</span>,
    models: <span className="mono">agentModels</span>,
    relay: <span className="mono">vision.relay</span>,
  })

  return (
    <div className={fold ? 'overlay ext-overlay rm-fold' : 'overlay ext-overlay'} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ext-page rm-page pop-in" role="dialog" aria-label={tr('Sub-agent models')} aria-modal="true" onKeyDown={fold ? keepInDialog : undefined}>
        <header className="ext-head">
          <div className="ext-title">
            {fold ? <FoldSprite size={44} /> : <span className="ext-title-icon">
              <Network size={16} />
            </span>}
            <div>
              <h2>{fold ? tr('Sub-agent models') : tr('Sub-agents · models')}</h2>
              <div className="faint xsmall">{fold ? (zh ? '设置对所有工作区生效，从下次分工开始使用。' : 'Applies across workspaces on the next delegation.') : tr('Pick the model each role runs on when the agent delegates with Task. Your choice wins over the role file and the model the agent asks for.')}</div>
            </div>
          </div>
          <span className="grow" />
          {anyPinned && (
            <button className="btn sm ghost" disabled={!!busy || resetting} onClick={() => void resetAll()}>
              {resetting ? <Spinner /> : <RotateCcw size={13} />} {tr('Reset all')}
            </button>
          )}
          <button className="icon-btn sm" onClick={onClose} title={tr('Close (Esc)')} aria-label={tr('Close sub-agent models')}>
            <X size={15} />
          </button>
        </header>
        {fold && <div className="rm-fold-tools">
          <div className="rm-current">
            <span>{tr('Main model')}</span>
            <bdi title={main}>{main}</bdi>
          </div>
          <div className="rm-filter">
            <Search size={14} aria-hidden />
            <input ref={search} aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={(e) => filter(e.target.value)} />
            {query && <button type="button" aria-label={tr('Clear')} onClick={() => { filter(''); search.current?.focus() }}><X size={14} /></button>}
          </div>
        </div>}
        <div className="rm-body" aria-live="polite">
          {!fold && <div className="rm-main-card">
            <span className="rm-main-label faint xsmall">{tr('Main model')}</span>
            <span className="rm-main-model mono">{modelText(providers, mainModel) || tr('Not chosen yet')}</span>
            <span className="grow" />
            <span className="faint xsmall">{roles ? pinnedCount(roles) : ''}</span>
          </div>}
          {note && !error && (
            <div className="ext-note" role="status">
              <Check size={13} /> {maskText(note)}
            </div>
          )}
          {error && (
            <div className="ag-error" role="alert">
              <CircleAlert size={13} /> <span>{error}</span>
              <button type="button" className="btn sm ghost" disabled={!!busy || resetting} onClick={() => void load()}>{tr('Reload')}</button>
            </div>
          )}
          {!roles && !error && (
            <div className="panel-empty">
              <Spinner /> {tr('Loading roles…')}
            </div>
          )}
          {roles && !shown?.length && !relayVisible && <div className="panel-empty">{tr('No results')}</div>}
          <ul className="rm-list">
            {shown?.map((r) => {
              const sum = roleModelSummary(providers, r, mainModel)
              const tint = fold && tints[foldRole(r)]
              return (
                <li key={r.name} className={`rm-row ${r.pinned ? 'pinned' : ''}`} data-role={r.name}>
                  {tint ? <FoldSprite color={tint} size={38} /> : <RoleBadge role={r.name} size={32} />}
                  <div className="rm-text">
                    <div className="rm-line">
                      <span className="rm-name">{roleName(r.name)}</span>
                      <span className="rm-source faint xsmall">{r.source === 'plugin' && r.plugin ? tr('Plugin · {name}', { name: r.plugin }) : SOURCE[r.source] ?? r.source}</span>
                    </div>
                    <div className="rm-desc faint small" title={description(r)}>
                      {description(r)}
                    </div>
                    <div className={`rm-sum xsmall tone-${sum.tone}`}>
                      <i className="rm-dot" aria-hidden /> {maskText(sum.text)}
                    </div>
                  </div>
                  <label className="rm-select">
                    <span className="sr-only">{tr('Model for {role}', { role: fold ? roleName(r.name) : r.name })}</span>
                    <select title={maskText(sum.text)} value={roleModelValue(r)} disabled={!!busy || resetting} onChange={(e) => void choose(r, e.target.value)}>
                      {roleModelGroups(providers, r, mainModel).map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.options.map((o) => (
                            <option key={o.value || 'default'} value={o.value} disabled={o.disabled}>
                              {o.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {busy === r.name ? <Spinner /> : fold && <ChevronDown size={14} aria-hidden />}
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="rm-vision" hidden={!relayVisible || !roles}>
          <h3 className="rm-section faint xsmall">{tr('Images')}</h3>
          <RelayCard
            client={client}
            providers={providers}
            relay={relay.user}
            workspaceRelay={relay.workspace}
            onSaved={(n) => {
              setNote(n)
              void load()
              onRelayChange?.()
            }}
          />
          </div>
          <div className="rm-foot faint xsmall">
            {fold ? <details><summary>{zh ? '保存位置与生效范围' : 'Storage and scope'}</summary>{info}</details> : info}
          </div>
        </div>
        {fold && roles && <div className="rm-tally">{pinnedCount(roles)}</div>}
      </div>
    </div>
  )
}
