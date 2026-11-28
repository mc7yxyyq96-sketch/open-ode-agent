// BL-214: Permissions panel → Rules: the allow / ask / deny rules in force for this chat (with where each comes from)
// and a "Test a command" box that shows what the agent would do with a command line — split the way this computer's
// shell reads it, which rule matched each part, and the verdict. Nothing is run.
import type { AgentClient } from '@ode/client'
import { modeLabel } from '@ode/client'
import type { CommandShell } from '@ode/core'
import type { PermissionCheckResponse, PermissionRuleChangeBody, PermissionRuleEntry, PermissionRulesResponse } from '@ode/server'
import { Ban, CircleCheck, CircleHelp, CornerDownLeft, FilePen, FileText, FileWarning, FlaskConical, Globe, Minus, Pencil, Pin, Plug, Plus, RotateCw, ShieldAlert, Undo2, Wrench, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { t as tr, tn } from '../i18n'
import { RULE_HOMES, RULE_LISTS, outsideSummary, ruleFileLabel, ruleKey, rulesErrorText, type OutsideRulesEvent, SHELLS, callRuleNames, callWhat, changeSummary, checkErrorText, commandStatus, editable, groupRules, homeLabel, listHint, listTitle, otherForms, ruleInputProblem, ruleMeaning, sampleCommand, shellName, sourceLabel, sourceTitle, suggestRuleFor, undoChange, verdict, verdictNote, type CheckTone, type RuleHome, type RuleList } from '../lib/perm-rules'
import { Spinner } from './Tool'
import { maskCommand } from '../lib/mask' // INV-7h
import { permReason } from '../lib/transcript-text'

const LIST_ICON: Record<RuleList, (s: number) => ReactElement> = {
  deny: (s) => <Ban size={s} />,
  ask: (s) => <CircleHelp size={s} />,
  allow: (s) => <CircleCheck size={s} />,
}

function ToneIcon({ tone, size = 12 }: { tone: CheckTone; size?: number }) {
  if (tone === 'ok') return <CircleCheck size={size} />
  if (tone === 'err') return <Ban size={size} />
  if (tone === 'warn') return <CircleHelp size={size} />
  return <Minus size={size} />
}

export function CheckResult({ x, onMakeRule }: { x: PermissionCheckResponse; onMakeRule?: (rule: string, list: RuleList) => void }) {
  const v = verdict(x.explanation.result)
  const note = verdictNote(x)
  const cmds = x.explanation.commands
  const call = x.explanation.call
  return (
    <div className={`perm-result ${v.tone}`} data-testid="perm-test-result" role="status" aria-live="polite">
      <div className="perm-verdict">
        <span className="perm-verdict-icon">
          {x.explanation.result.safety ? <ShieldAlert size={15} /> : <ToneIcon tone={v.tone} size={15} />}
        </span>
        <span className="perm-verdict-text">
          <strong>{v.label}</strong>
          <span className="perm-verdict-reason">{v.reason}</span>
        </span>
      </div>
      {note && <div className="perm-note">{note}</div>}
      {call && <CallRow c={call} safety={!!x.explanation.result.safety} onMakeRule={onMakeRule} />}
      {cmds.length > 0 && (
        <ol className="perm-cmds" aria-label={tn(cmds.length, '{n} command', '{n} commands')}>
          {cmds.map((c, i) => {
            const st = commandStatus(c)
            const forms = otherForms(c)
            return (
              <li key={i} className={`perm-cmd ${st.tone}`}>
                <span className="perm-cmd-icon">
                  <ToneIcon tone={st.tone} size={11} />
                </span>
                <span className="perm-cmd-main">
                  <code className="perm-cmd-text" title={maskCommand(c.command)}>
                    {maskCommand(c.command)}
                  </code>
                  <span className="perm-cmd-why">
                    {st.label}
                    {st.rule && <code className="perm-rule-chip">{st.rule}</code>}
                  </span>
                  {forms.length > 0 && <span className="perm-cmd-forms">{tr('also matched as: {forms}', { forms: forms.join(' · ') })}</span>}
                </span>
                {onMakeRule && !c.rule && !c.workspaceCd && (
                  <span className="perm-cmd-acts">
                    <button type="button" className="perm-mini ok" data-testid="perm-make-allow" onClick={() => onMakeRule(suggestRuleFor(c.command), 'allow')} title={tr('Add a rule so commands like this run without asking')}>
                      <Plus size={10} /> {tr('Allow')}
                    </button>
                    <button type="button" className="perm-mini err" onClick={() => onMakeRule(suggestRuleFor(c.command), 'deny')} title={tr('Add a rule so commands like this never run')}>
                      <Plus size={10} /> {tr('Deny')}
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

const CALL_ICON = { edit: FilePen, read: FileText, web: Globe, mcp: Plug, tool: Wrench }

/** BL-217: a checked file / web / MCP tool call: what it touches, the rules that can match it, the one that decided */
function CallRow({ c, safety, onMakeRule }: { c: NonNullable<PermissionCheckResponse['explanation']['call']>; safety: boolean; onMakeRule?: (rule: string, list: RuleList) => void }) {
  const st = commandStatus({ rule: c.rule } as Parameters<typeof commandStatus>[0])
  const what = callWhat(c)
  const Icon = CALL_ICON[what.icon]
  return (
    <ul className="perm-cmds perm-call" data-testid="perm-call">
      <li className={`perm-cmd ${st.tone}`}>
        <span className="perm-cmd-icon">
          <Icon size={11} />
        </span>
        <span className="perm-cmd-main">
          <span className="perm-call-what">
            <span className="perm-call-tool" title={c.tool}>
              {c.tool}
            </span>
            <span>{what.text}</span>
            {what.target && (
              <code className="perm-cmd-text" title={c.path ?? what.target}>
                {what.target}
              </code>
            )}
            {c.outside && <span className="perm-call-outside">{tr('outside the project')}</span>}
          </span>
          <span className="perm-cmd-why">
            <ToneIcon tone={st.tone} size={10} /> {st.label}
            {st.rule && <code className="perm-rule-chip">{st.rule}</code>}
          </span>
          {c.ruleNames.length > 0 && <span className="perm-cmd-forms">{tr('Rules that apply: {names}', { names: callRuleNames(c) })}</span>}
        </span>
        {onMakeRule && !c.rule && !safety && (
          <span className="perm-cmd-acts">
            <button type="button" className="perm-mini ok" data-testid="perm-make-allow" onClick={() => onMakeRule(c.suggest, 'allow')} title={tr('Add a rule so this runs without asking')}>
              <Plus size={10} /> {tr('Allow')}
            </button>
            <button type="button" className="perm-mini err" onClick={() => onMakeRule(c.suggest, 'deny')} title={tr('Add a rule so this never runs')}>
              <Plus size={10} /> {tr('Deny')}
            </button>
          </span>
        )}
      </li>
    </ul>
  )
}

const CALL_EXAMPLES = ['Edit(src/app.ts)', 'Read(.env)', 'https://docs.github.com/', 'mcp__github__create_issue']

type Draft = { list: RuleList; rule: string; source: RuleHome; from?: PermissionRuleEntry & { source: RuleHome } }

/** BL-216: the inline box for a new rule or an edit: which list, the rule, where it's saved */
export function RuleForm({ draft, busy, error, onChange, onSave, onCancel }: { draft: Draft; busy?: boolean; error?: string; onChange: (d: Draft) => void; onSave: () => void; onCancel: () => void }) {
  const problem = ruleInputProblem(draft.rule)
  const meaning = ruleMeaning(draft.rule)
  const same = !!draft.from && draft.from.rule === draft.rule.trim() && draft.from.list === draft.list && draft.from.source === draft.source
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.select()
    // the form can open below the fold in a small window: bring all of it (up to Save) into view
    ref.current?.closest('.perm-form')?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const id = draft.from ? 'perm-edit' : 'perm-add'
  return (
    <div
      className={`perm-form ${draft.list}`}
      data-testid="perm-rule-form"
      role="group"
      aria-label={draft.from ? tr('Edit rule') : tr('New rule')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <div className="perm-form-lists" role="radiogroup" aria-label={tr('What the rule does')}>
        {RULE_LISTS.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={draft.list === l} className={`perm-form-list ${l}${draft.list === l ? ' on' : ''}`} onClick={() => onChange({ ...draft, list: l })}>
            {LIST_ICON[l](11)} {listTitle(l)}
          </button>
        ))}
      </div>
      <input
        ref={ref}
        id={`${id}-rule`}
        data-testid="perm-rule-input"
        className={`perm-test-input${problem && draft.rule.trim() ? ' bad' : ''}`}
        value={draft.rule}
        spellCheck={false}
        autoComplete="off"
        maxLength={500}
        placeholder="Bash(npm test*)"
        aria-label={tr('Rule')}
        aria-invalid={!!problem && !!draft.rule.trim()}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange({ ...draft, rule: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (!problem && !same && !busy) onSave()
          }
        }}
      />
      <div id={`${id}-hint`} className={`perm-form-hint${problem && draft.rule.trim() ? ' bad' : ''}`} aria-live="polite">
        {draft.rule.trim() && problem ? problem : meaning ?? (problem || tr('Tool or Tool(pattern); * matches anything.'))}
      </div>
      <label className="perm-form-home">
        <span>{tr('Save in')}</span>
        <select data-testid="perm-rule-home" value={draft.source} onChange={(e) => onChange({ ...draft, source: e.target.value as RuleHome })}>
          {RULE_HOMES.map((h) => (
            <option key={h} value={h}>
              {homeLabel(h)}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <div className="perm-check-err" role="alert">
          {error}
        </div>
      )}
      <div className="perm-form-btns">
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          {tr('Cancel')}
        </button>
        <button type="button" className="btn sm primary" data-testid="perm-rule-save" disabled={!!problem || same || busy} onClick={onSave}>
          {busy ? <Spinner /> : null}
          {draft.from ? tr('Save rule') : tr('Add rule')}
        </button>
      </div>
    </div>
  )
}

/**
 * `outside`: the last `permissions.rules` event for this chat (BL-218: a settings file edited by hand, by git or by
 * another app): the list reloads and says what changed, with the new rules highlighted.
 */
export function PermRules({ client, sid, refreshKey, outside }: { client?: AgentClient; sid: string; refreshKey?: unknown; outside?: { seq: number; e: OutsideRulesEvent } }) {
  const [data, setData] = useState<PermissionRulesResponse>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [cmd, setCmd] = useState('')
  const [shell, setShell] = useState<CommandShell>()
  const [res, setRes] = useState<PermissionCheckResponse>()
  const [checking, setChecking] = useState(false)
  const [checkErr, setCheckErr] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  // BL-216: the open add/edit box (one at a time), its save state, and the last change with its Undo
  const [draft, setDraft] = useState<Draft>()
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState<string>()
  const [last, setLast] = useState<{ change: PermissionRuleChangeBody; undone?: boolean }>()
  // BL-218: what an outside edit changed (shown until dismissed or the next change made here)
  const [edited, setEdited] = useState<{ text: string; fresh: Set<string> }>()

  const load = useCallback(() => {
    if (!client) return
    setLoading(true)
    client.permissionRules(sid).then(
      (d) => (setData(d), setError(undefined), setLoading(false)),
      (e) => (setError(e?.message ?? String(e)), setLoading(false)),
    )
  }, [client, sid])
  useEffect(() => {
    setData(undefined)
    setRes(undefined)
    setShell(undefined)
    setDraft(undefined)
    setLast(undefined)
    setEdited(undefined)
  }, [sid])

  const change = async (body: PermissionRuleChangeBody, o: { undo?: boolean } = {}) => {
    if (!client) return false
    setSaving(true)
    setSaveErr(undefined)
    try {
      const r = await client.changePermissionRules(sid, body)
      setData(r)
      setEdited(undefined)
      setLast({ change: body, ...(o.undo ? { undone: true } : {}) })
      return true
    } catch (e: any) {
      const msg = e?.code === 'not_found' ? tr('That rule was changed outside this panel. The list is reloaded; try again.') : (e?.message ?? String(e))
      setSaveErr(msg)
      if (e?.code === 'not_found') load()
      return false
    } finally {
      setSaving(false)
    }
  }
  const saveDraft = async () => {
    if (!draft) return
    const add = { list: draft.list, rule: draft.rule.trim(), source: draft.source }
    const body: PermissionRuleChangeBody = draft.from ? { remove: { list: draft.from.list, rule: draft.from.rule, source: draft.from.source }, add } : { add }
    if (await change(body)) setDraft(undefined)
  }
  const openDraft = (d: Draft) => {
    setSaveErr(undefined)
    setDraft(d)
  }
  useEffect(load, [load, refreshKey])
  useEffect(() => {
    if (!outside) return
    const text = outsideSummary(outside.e)
    if (text) setEdited({ text, fresh: new Set(outside.e.added.map(ruleKey)) })
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outside?.seq])

  const run = async (command = cmd, sh = shell) => {
    if (!client || !command.trim()) return
    setChecking(true)
    setCheckErr(undefined)
    try {
      setRes(await client.permissionCheck(sid, { command, ...(sh ? { shell: sh } : {}) }))
    } catch (e: any) {
      setRes(undefined) // BL-217: an old verdict under a new error reads as the answer to the new text
      setCheckErr(checkErrorText(e?.message ?? String(e)))
    } finally {
      setChecking(false)
    }
  }
  // the rules changed (an "Allow always" answer, a settings edit): test the same command again
  useEffect(() => {
    if (res && data) void run(res.command)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  if (error && !data) return <div className="panel-empty">{error}</div>
  if (!data)
    return (
      <div className="panel-empty">
        <Spinner /> {tr('Loading rules…')}
      </div>
    )
  const here = data.shell
  const sh = shell ?? here
  const groups = groupRules(data.rules)
  const tryRule = (rule: string) => {
    const s = sampleCommand(rule)
    if (!s) return
    setCmd(s)
    void run(s)
    input.current?.focus()
  }
  return (
    <div className="perm-rules" data-testid="perm-rules">
      <div className="panel-sub">
        <span>
          {tr('Mode {mode}', { mode: tr(modeLabel(data.mode)) })} · {tr('commands run in {shell}', { shell: shellName(here) })}
        </span>
        <span className="grow" />
        <button className="icon-btn sm" data-testid="perm-rules-reload" onClick={load} title={tr('Reload rules')} aria-label={tr('Reload permission rules')} disabled={loading}>
          {loading ? <Spinner /> : <RotateCw size={13} />}
        </button>
      </div>
      {data.rulesError && (
        <div className="perm-file-problem" role="alert" data-testid="perm-rules-error">
          <FileWarning size={13} />
          <div>
            <div className="perm-file-problem-title">{rulesErrorText(data.rulesError).title}</div>
            <code className="perm-file-problem-msg">{data.rulesError.message}</code>
            <div className="perm-file-problem-after">{rulesErrorText(data.rulesError).after}</div>
          </div>
        </div>
      )}
      {edited && !data.rulesError && (
        <div className="perm-outside" role="status" data-testid="perm-outside">
          <FilePen size={12} />
          <span className="perm-outside-text">{edited.text}</span>
          <span className="perm-undo-note">{tr('Edited outside Ode Agent. Open chats already use it.')}</span>
          <button type="button" className="icon-btn sm" aria-label={tr('Dismiss')} onClick={() => setEdited(undefined)}>
            <X size={12} />
          </button>
        </div>
      )}
      {data.execApproval && (
        <div className="perm-exec-note">
          <ShieldAlert size={13} /> <span>{tr('Every command asks first here: {why}', { why: permReason(data.execApproval) })}</span>
        </div>
      )}

      <form
        className="perm-test"
        onSubmit={(e) => {
          e.preventDefault()
          void run()
        }}
      >
        <label className="perm-test-title" htmlFor="perm-test-input">
          <FlaskConical size={13} /> {tr('Test a command or tool call')}
          <span className="perm-test-safe">{tr('nothing is run')}</span>
        </label>
        <div className="perm-test-row">
          <input
            id="perm-test-input"
            ref={input}
            data-testid="perm-test-input"
            className="perm-test-input"
            value={cmd}
            spellCheck={false}
            autoComplete="off"
            placeholder={sh === 'bash' ? 'git status && npm test' : sh === 'powershell' ? 'Get-ChildItem; npm test' : 'dir & npm test'}
            onChange={(e) => setCmd(e.target.value)}
            maxLength={4000}
            aria-describedby="perm-test-hint"
          />
          <button type="submit" className="btn sm primary perm-test-go" disabled={!cmd.trim() || checking} title={tr('Check (Enter)')}>
            {checking ? <Spinner /> : <CornerDownLeft size={13} />}
            {tr('Check')}
          </button>
        </div>
        <div className="perm-test-opts" id="perm-test-hint">
          <label className="perm-shell">
            <span>{tr('Read as')}</span>
            <select
              data-testid="perm-test-shell"
              value={sh}
              onChange={(e) => {
                const v = e.target.value as CommandShell
                setShell(v === here ? undefined : v)
                if (cmd.trim()) void run(cmd, v)
              }}
            >
              {SHELLS.map((s) => (
                <option key={s} value={s}>
                  {s === here ? tr('{shell} (this computer)', { shell: shellName(s) }) : shellName(s)}
                </option>
              ))}
            </select>
          </label>
          <span className="perm-test-hint">{tr('Uses this chat’s mode and rules.')}</span>
        </div>
        <div className="perm-test-examples">
          <span>{tr('Also file, web and MCP calls:')}</span>
          {CALL_EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              className="perm-example"
              title={tr('Check {call}', { call: ex })}
              onClick={() => {
                setCmd(ex)
                void run(ex)
              }}
            >
              {ex}
            </button>
          ))}
        </div>
        {checkErr && <div className="perm-check-err">{checkErr}</div>}
        {res && <CheckResult x={res} onMakeRule={client ? (rule, list) => openDraft({ list, rule, source: 'local' }) : undefined} />}
      </form>

      {last && (
        <div className="perm-undo" role="status" data-testid="perm-undo">
          <span className="perm-undo-text">{last.undone ? tr('Undone.') : changeSummary(last.change)}</span>
          <span className="perm-undo-note">{tr('Open chats use it from their next step.')}</span>
          {!last.undone && (
            <button type="button" className="btn sm ghost" data-testid="perm-undo-btn" disabled={saving} onClick={() => void change(undoChange(last.change), { undo: true })}>
              <Undo2 size={12} /> {tr('Undo')}
            </button>
          )}
          <button type="button" className="icon-btn sm" aria-label={tr('Dismiss')} onClick={() => setLast(undefined)}>
            <X size={12} />
          </button>
        </div>
      )}
      <div className="perm-lists">
        {RULE_LISTS.map((l) => (
          <section key={l} className={`perm-list ${l}`} aria-label={listTitle(l)} data-list={l}>
            <h4 className="perm-list-head" title={listHint(l)}>
              <span className="perm-list-icon">{LIST_ICON[l](12)}</span>
              {listTitle(l)}
              <span className="count">{groups[l].length}</span>
              <span className="grow" />
              {client && (
                <button
                  type="button"
                  className="icon-btn sm perm-add"
                  data-testid={`perm-add-${l}`}
                  aria-label={tr('Add a rule to {list}', { list: listTitle(l) })}
                  title={tr('Add a rule to {list}', { list: listTitle(l) })}
                  onClick={() => openDraft({ list: l, rule: '', source: 'local' })}
                >
                  <Plus size={12} />
                </button>
              )}
            </h4>
            {draft && !draft.from && draft.list === l && <RuleForm draft={draft} busy={saving} error={saveErr} onChange={setDraft} onSave={() => void saveDraft()} onCancel={() => setDraft(undefined)} />}
            {groups[l].length ? (
              <ul className="perm-list-items">
                {groups[l].map((r, i) => {
                  const sample = sampleCommand(r.rule)
                  const editing = draft?.from && draft.from.list === r.list && draft.from.rule === r.rule && draft.from.source === r.source
                  if (editing)
                    return (
                      <li key={`${r.rule}-${i}`} className="perm-rule-edit">
                        <RuleForm draft={draft!} busy={saving} error={saveErr} onChange={setDraft} onSave={() => void saveDraft()} onCancel={() => setDraft(undefined)} />
                      </li>
                    )
                  const src = r.source
                  return (
                    <li key={`${r.rule}-${i}`} className={`perm-rule${edited?.fresh.has(ruleKey(r)) ? ' fresh' : ''}`} data-source={src}>
                      {sample ? (
                        <button type="button" className="perm-rule-text" onClick={() => tryRule(r.rule)} title={tr('Try “{cmd}” in the test box', { cmd: sample })}>
                          {r.rule}
                        </button>
                      ) : (
                        <code className="perm-rule-text">{r.rule}</code>
                      )}
                      <span className={`perm-src ${src}`} title={sourceTitle(src)}>
                        {sourceLabel(src)}
                      </span>
                      {client && editable(src) ? (
                        <span className="perm-rule-acts">
                          {src === 'session' && (
                            <button
                              type="button"
                              className="icon-btn xs"
                              data-testid="perm-rule-keep"
                              disabled={saving}
                              title={tr('Keep it: save to this project, only on this computer')}
                              aria-label={tr('Keep {rule} for this project', { rule: r.rule })}
                              onClick={() => void change({ remove: { list: r.list, rule: r.rule, source: 'session' }, add: { list: r.list, rule: r.rule, source: 'local' } })}
                            >
                              <Pin size={11} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn xs"
                            data-testid="perm-rule-edit"
                            title={tr('Edit rule')}
                            aria-label={tr('Edit {rule}', { rule: r.rule })}
                            onClick={() => openDraft({ list: r.list, rule: r.rule, source: src, from: { ...r, source: src } })}
                          >
                            <Pencil size={11} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn xs danger"
                            data-testid="perm-rule-remove"
                            disabled={saving}
                            title={src === 'session' ? tr('Stop: ask again in this chat') : tr('Remove rule')}
                            aria-label={tr('Remove {rule}', { rule: r.rule })}
                            onClick={() => void change({ remove: { list: r.list, rule: r.rule, source: src } })}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              !(draft && !draft.from && draft.list === l) && <div className="perm-list-empty">{tr('None')}</div>
            )}
          </section>
        ))}
      </div>
      {saveErr && !draft && (
        <div className="perm-check-err" role="alert">
          {saveErr}
        </div>
      )}
      <div className="perm-files">
        <div>{tr('Rules come from these files (later ones add to earlier ones):')}</div>
        {data.files.map((f) => (
          <code key={f.source} className={f.exists ? '' : 'missing'} title={f.path}>
            {ruleFileLabel(f.source)}
            {!f.exists && <span className="perm-file-missing"> · {tr('not created')}</span>}
            {data.rulesError?.file === f.path && <span className="perm-file-broken"> · {tr('has a problem')}</span>}
          </code>
        ))}
      </div>
    </div>
  )
}
