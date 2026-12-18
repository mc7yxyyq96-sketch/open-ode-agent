import type { ProxyPutBody, ProxyResponse, RefineBody, RefineResponse, RefineSettingsResponse } from '@ode/server'
import type { Adoption, EstimateResponse, EvalSetResponse, EvalSetSummary, EvolveBody, EvolveDiffResponse, EvolveResponse, OptimizeBody, OptimizeRun, OptimizeRunSummary, OptimizeRunsResponse, SelfImprovePutBody, SelfImproveResponse } from '@ode/server'
import type { EnterprisePutBody, EnterpriseResponse, ConnectionBody, ConnectionSummary, ConnectionsResponse, ConnectionTestResponse, ProbeKeyResponse, ServerInfoResponse, McpPresetsResponse, McpPresetCheckResponse, McpPresetCheckAllResponse, PluginInstallBody, PluginOp, PluginOpsResponse, PluginPreviewResponse, ActivityEvent, CompactBody, ForkBody, ExecutePlanBody, ExecutePlanResponse, StartGoalBody, StartGoalResponse, ForkResponse, ExportResponse, PermissionAuditResponse, PermissionAuditAllResponse, PermissionRulesResponse, PermissionCheckBody, PermissionCheckResponse, PermissionRuleChangeBody, PermissionRuleChangeResponse, SessionSearchResponse, ConfigResponse, CreateSessionBody, ModelChoicesResponse, FilesResponse, FilePeekResponse, FileStatResponse, SearchFilesResponse, JobInfo, HelperInfo, JobOutputResponse, WorkspaceResponse, McpResponse, HooksResponse, UsageResponse, PermissionAnswerBody, QuestionAnswerBody, QueueItem, SendResponse, SkillSummary, PluginsResponse, PluginSummary, RolesResponse, LocalModelsBody, LocalModelsResponse, SpendLimitBody, SpendLimitResponse, ReplyLanguageBody, ReplyLanguageResponse, SandboxBody, SandboxResponse, CodeIndexResponse, CodeIndexWarmResponse, CodeIndexClearResponse, LspStatusResponse, LspActionResponse, InstructionsResponse, UpdateQueueBody, SessionDetail, DismissInterruptedResponse, SessionSummary, SubagentSummary, SubagentTranscript, UpdateSessionBody, WireEvent, GitStatusResponse, GitCommitResponse, GitDiffResponse, GitDraftResponse, ReviewListResponse, ReviewDiffResponse, ReviewScope, WorktreesResponse, WorktreeInfo, MergeStrategy, MergeWorktreeResponse, RemoveWorktreeResponse, SplitBranchStatesResponse, MergeSplitBranchResponse, DiscardSplitBranchResponse, MergeSplitOrderedResponse, RerunSplitChildBody, RerunSplitChildResponse, SendBody, SideChatBody, SideChatStreamEvent, SkillCreateBody, SkillDetailResponse, SkillViewResponse, SkillEditBody, SkillExportBody, SkillFromChatBody, SkillFromChatResponse, SkillImportBody, SkillImportPreview, SkillLibraryResponse, } from '@ode/server'
import type { SplitRetry, SplitRetryBody, SplitRetryList, StartSplitCheckBody, SplitCheckList, SplitCheck } from '@ode/server'
import { WorkflowClientMethods } from './client-workflow' // workflow board (extends PresetClientMethods ->...)
import { SSEParser } from './sse'
import { openSseSubscription, trackOpeningStream, waitForOpeningStream, type OpeningStreamMap } from './sse-stream'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** machine-readable reason when the server sends one (e.g. git: 'dirty', 'conflicts', 'unmerged') */
    public code?: string,
    /** files the error is about (e.g. the conflicting paths of a worktree merge) */
    public files?: string[],
    /** a command that fixes it (e.g. `gh auth login`, `git push -u origin feat`) */
    public hint?: string,
    /** Current approved edits requiring confirmation before replacement. */
    public lessonConflicts?: Pick<import('@ode/server').WorkLesson, 'id' | 'revision' | 'title' | 'text'>[],
  ) {
    super(message)
  }
}

export interface Subscription {
  close(): void
  /** resolves when the stream ends (closed or failed) */
  done: Promise<void>
}

/** Typed HTTP + SSE client for the local agent server. */
export class AgentClient extends WorkflowClientMethods {
  private readonly openingStreams: OpeningStreamMap = new Map()
  private previewClient?: string

  constructor(
    public baseUrl: string,
    private token: string,
    private fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    super()
  }

  protected async raw(method: string, p: string, body?: unknown): Promise<Response> {
    if (method !== 'GET') {
      const m = /^\/api\/sessions\/([^/?]+)/.exec(p)
      if (m) await waitForOpeningStream(this.openingStreams, decodeURIComponent(m[1]!))
    }
    return this.fetchImpl(this.baseUrl + p, { method, headers: { Authorization: `Bearer ${this.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  }

  protected async req<T>(method: string, p: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    if (method !== 'GET') {
      const m = /^\/api\/sessions\/([^/?]+)/.exec(p)
      if (m) await waitForOpeningStream(this.openingStreams, decodeURIComponent(m[1]!))
    }
    const res = await this.fetchImpl(this.baseUrl + p, {
      method,
      ...(signal ? { signal } : {}),
      headers: { Authorization: `Bearer ${this.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = (await res.json().catch(() => ({}))) as any
    if (!res.ok) throw new ApiError(res.status, json.error ?? res.statusText, typeof json.code === 'string' ? json.code : undefined,
      Array.isArray(json.files) ? json.files : undefined, typeof json.hint === 'string' ? json.hint : undefined,
      json.code === 'lesson_overlap' && Array.isArray(json.lessonConflicts) ? json.lessonConflicts : undefined)
    return json as T
  }

  config() {
    return this.req<ConfigResponse>('GET', '/api/config')
  }
  /** git status of the repo containing `cwd` (`status: null` outside a repo) */
  gitStatus(cwd: string) {
    return this.req<GitStatusResponse>('GET', `/api/git/status?cwd=${encodeURIComponent(cwd)}`)
  }
  gitStage(cwd: string, paths: string[]) {
    return this.req<GitStatusResponse>('POST', '/api/git/stage', { cwd, paths })
  }
  gitUnstage(cwd: string, paths: string[]) {
    return this.req<GitStatusResponse>('POST', '/api/git/unstage', { cwd, paths })
  }
  gitDiff(cwd: string, path: string, staged = false) {
    return this.req<GitDiffResponse>('GET', `/api/git/diff?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}${staged ? '&staged=1' : ''}`)
  }
  /** commit the staged changes (or all with `all`); the server never pushes */
  gitCommit(cwd: string, message: string, o: { all?: boolean } = {}) {
    return this.req<GitCommitResponse>('POST', '/api/git/commit', { cwd, message, ...(o.all ? { all: true } : {}) })
  }
  /** a commit message drafted by the session's model */
  /** agent task worktrees of the repo containing `cwd` (`root: null` outside a repo) */
  worktrees(cwd: string) {
    return this.req<WorktreesResponse>('GET', `/api/worktrees?cwd=${encodeURIComponent(cwd)}`)
  }
  createWorktree(cwd: string, o: { name?: string; base?: string } = {}) {
    return this.req<WorktreeInfo>('POST', '/api/worktrees', { cwd, ...o })
  }
  mergeWorktree(cwd: string, id: string, o: { strategy?: MergeStrategy; message?: string; commitPending?: boolean } = {}) {
    return this.req<MergeWorktreeResponse>('POST', `/api/worktrees/${encodeURIComponent(id)}/merge`, { cwd, ...o })
  }
  removeWorktree(cwd: string, id: string, o: { force?: boolean } = {}) {
    return this.req<RemoveWorktreeResponse>('POST', `/api/worktrees/${encodeURIComponent(id)}/remove`, { cwd, ...o })
  }
  /** Read retained branch tips relative to HEAD. Inclusion alone does not establish a merge. */
  splitBranchStates(cwd: string, branches: string[]) {
    return this.req<SplitBranchStatesResponse>('POST', '/api/split/states', { cwd, branches })
  }
  splitChecks(sessionId: string) {
    return this.req<SplitCheckList>('GET', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-checks')
  }
  startSplitCheck(sessionId: string, body: StartSplitCheckBody) {
    return this.req<SplitCheck>('POST', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-checks', body)
  }
  answerSplitCheck(sessionId: string, id: string, approvalId: string, allow: boolean, visual?: true, runtime?: { vision?: true; stack?: true }) {
    return this.req<SplitCheck>('POST', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-checks/' + encodeURIComponent(id) + '/answer', {
      approvalId, allow, ...(allow && visual ? { visual } : {}),
      ...(allow && visual && runtime?.vision ? { vision: true } : {}),
      ...(allow && visual && runtime?.stack ? { stack: true } : {}),
    })
  }
  stopSplitCheck(sessionId: string, id: string) {
    return this.req<SplitCheck>('POST', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-checks/' + encodeURIComponent(id) + '/stop')
  }
  /** Apply the tested candidate only. Older clients without a receipt receive HTTP 409. */
  mergeSplitBranch(cwd: string, branch: string, o: { message?: string; checkId?: string } = {}) {
    return this.req<MergeSplitBranchResponse>('POST', '/api/split/merge', { cwd, branch, ...o })
  }
  /** delete a retained Split branch after review */
  discardSplitBranch(cwd: string, branch: string) {
    return this.req<DiscardSplitBranchResponse>('POST', '/api/split/discard', { cwd, branch })
  }
  /** Apply the tested combination in one fast-forward. */
  mergeSplitOrdered(cwd: string, branches: string[], o: { message?: string; checkId?: string } = {}) {
    return this.req<MergeSplitOrderedResponse>('POST', '/api/split/merge-ordered', { cwd, branches, ...o })
  }
  splitRetries(sessionId: string, toolCallId?: string) {
    const query = toolCallId === undefined ? '' : '?toolCallId=' + encodeURIComponent(toolCallId)
    return this.req<SplitRetryList>('GET', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-retries' + query)
  }
  startSplitRetry(sessionId: string, body: SplitRetryBody) {
    return this.req<SplitRetry>('POST', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-retries', body)
  }
  stopSplitRetry(sessionId: string, retryId: string) {
    return this.req<SplitRetry>('POST', '/api/sessions/' + encodeURIComponent(sessionId) + '/split-retries/' + encodeURIComponent(retryId) + '/stop')
  }
  /** re-run one Split child in a fresh agent/split-rerun-* worktree; the old branch stays */
  rerunSplitChild(body: RerunSplitChildBody) {
    return this.req<RerunSplitChildResponse>('POST', '/api/split/rerun', body)
  }
  gitDraft(sessionId: string) {
    return this.req<GitDraftResponse>('POST', `/api/sessions/${sessionId}/git/draft`)
  }
  /** files changed in a review scope: this turn (latest or `index`), this session, or the working tree vs HEAD */
  review(sessionId: string, scope: ReviewScope = 'turn', index?: number) {
    return this.req<ReviewListResponse>('GET', `/api/sessions/${sessionId}/review?scope=${scope}${index !== undefined ? `&index=${index}` : ''}`)
  }
  /** one file's diff in a review scope, with the whole file as context */
  reviewDiff(sessionId: string, scope: ReviewScope, path: string, index?: number) {
    return this.req<ReviewDiffResponse>(
      'GET',
      `/api/sessions/${sessionId}/review/diff?scope=${scope}&path=${encodeURIComponent(path)}${index !== undefined ? `&index=${index}` : ''}`,
    )
  }
  listSessions() {
    return this.req<SessionSummary[]>('GET', '/api/sessions')
  }
  /** full-text search over titles, folders and message text */
  searchSessions(q: string) {
    return this.req<SessionSummary[]>('GET', `/api/sessions?q=${encodeURIComponent(q)}`)
  }
  deleteSession(id: string) {
    return this.req<{ ok: true }>('DELETE', `/api/sessions/${id}`)
  }
  mcpStatus(cwd: string) {
    return this.req<McpResponse>('GET', `/api/mcp?cwd=${encodeURIComponent(cwd)}`)
  }
  restartMcp(cwd: string, name: string) {
    return this.req<McpResponse>('POST', '/api/mcp/restart', { cwd, name })
  }
  /** configured hooks for a workspace and recent runs from the hook log */
  hooks(cwd: string) {
    return this.req<HooksResponse>('GET', `/api/hooks?cwd=${encodeURIComponent(cwd)}`)
  }
  /** turn all hooks off (or back on) for a workspace via .ode/settings.local.json */
  setHooksDisabled(cwd: string, disabled: boolean) {
    return this.req<HooksResponse>('POST', '/api/hooks/disabled', { cwd, disabled })
  }
  /** paid model calls from the usage ledger: per day, session and model (`tz` = minutes east of UTC) */
  usage(o: { days?: number; cwd?: string; tz?: number } = {}) {
    const q = new URLSearchParams()
    if (o.days) q.set('days', String(o.days))
    if (o.cwd) q.set('cwd', o.cwd)
    q.set('tz', String(o.tz ?? -new Date().getTimezoneOffset()))
    return this.req<UsageResponse>('GET', `/api/usage?${q}`)
  }
  /** scheduled tasks (run while the app is open) */
  // ---- one-click MCP presets (Playwright) and trusted sites for the browser guard ----
  mcpPresets(cwd?: string) {
    return this.req<McpPresetsResponse>('GET', `/api/mcp/presets${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }

  setMcpPreset(id: string, enabled: boolean, options?: Record<string, boolean>) {
    return this.req<McpPresetsResponse>('PUT', `/api/mcp/presets/${encodeURIComponent(id)}`, { enabled, ...(options ? { options } : {}) })
  }
  /** off for this project folder only (global catalog entry stays) */
  setMcpPresetWorkspace = (id: string, cwd: string, off: boolean) => this.req<McpPresetsResponse>('PUT', `/api/mcp/presets/${encodeURIComponent(id)}/workspace`, { cwd, off })
  /** start a catalog server once, list its tools, stop it */
  checkMcpPreset = (id: string) => this.req<McpPresetCheckResponse>('POST', `/api/mcp/presets/${encodeURIComponent(id)}/check`)
  /** Test every catalog server once */
  checkAllMcpPresets = () => this.req<McpPresetCheckAllResponse>('POST', '/api/mcp/presets/check-all')



  /** with `session`: plugin skills limited to that session's plugin pick */
  skills(cwd: string, session?: string) {
    return this.req<SkillSummary[]>('GET', `/api/skills?cwd=${encodeURIComponent(cwd)}${session ? `&session=${encodeURIComponent(session)}` : ''}`)
  }
  /** skills library: every layer, create / edit / from-chat, import (preview first), export */
  skillLibrary(cwd: string) {
    return this.req<SkillLibraryResponse>('GET', `/api/skills/library?cwd=${encodeURIComponent(cwd)}`)
  }
  createSkill(body: SkillCreateBody) {
    return this.req<{ path: string; name: string; version: number; updatedAt: string }>('POST', '/api/skills/library', body)
  }
  /** read one of your skills for the edit form */
  readSkill(cwd: string, scope: 'user' | 'project', name: string) {
    return this.req<SkillDetailResponse>('GET', `/api/skills/library/item?cwd=${encodeURIComponent(cwd)}&scope=${scope}&name=${encodeURIComponent(name)}`)
  }
  /** view any layer's body (built-ins included) */
  viewSkill(cwd: string, name: string) {
    return this.req<SkillViewResponse>('GET', `/api/skills/library/view?cwd=${encodeURIComponent(cwd)}&name=${encodeURIComponent(name)}`)
  }
  /** edit in place (description / body / rename); bumps version */
  editSkill(body: SkillEditBody) {
    return this.req<{ path: string; name: string; version: number; updatedAt: string }>('PUT', '/api/skills/library', body)
  }
  /** draft (and optionally save) a skill from chat text */
  skillFromChat(body: SkillFromChatBody) {
    return this.req<SkillFromChatResponse>('POST', '/api/skills/from-chat', body)
  }
  previewSkillImport(body: SkillImportBody) {
    return this.req<SkillImportPreview>('POST', '/api/skills/import/preview', body)
  }
  importSkill(body: SkillImportBody) {
    return this.req<{ name: string; dir: string; preview: SkillImportPreview }>('POST', '/api/skills/import', body)
  }
  exportSkill(body: SkillExportBody) {
    return this.req<{ dir: string; files: number }>('POST', '/api/skills/export', body)
  }
  setBuiltinSkill(name: string, enabled: boolean) {
    return this.req<{ ok: true }>('PUT', `/api/skills/builtin/${encodeURIComponent(name)}`, { enabled })
  }
  /** several built-ins on / off in one save */
  setBuiltinSkills(names: string[], enabled: boolean) {
    return this.req<{ ok: true; changed: number }>('PUT', '/api/skills/builtin', { names, enabled })
  }
  /** installed plugins; with cwd, also which ones a session there loads */
  plugins(cwd?: string) {
    return this.req<PluginsResponse>('GET', `/api/plugins${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** turn an installed plugin (or one of its skills, short name) on or off */
  setPluginEnabled(name: string, enabled: boolean, skill?: string) {
    return this.req<{ plugin?: PluginSummary }>('POST', `/api/plugins/${encodeURIComponent(name)}/enabled`, skill ? { enabled, skill } : { enabled })
  }
  /** trust (run) or stop trusting a plugin's hooks; `digest` = the files the user reviewed */
  setPluginHooksTrusted(name: string, trusted: boolean, digest?: string) {
    return this.req<{ plugin?: PluginSummary }>('POST', `/api/plugins/${encodeURIComponent(name)}/trust`, digest ? { trusted, digest } : { trusted })
  }
  /** fetch a source (absolute folder, ~/…, or git URL[#ref]) and show what installing it would add; nothing is installed */
  previewPlugin(body: PluginInstallBody) {
    return this.req<PluginPreviewResponse>('POST', '/api/plugins/preview', body)
  }
  /** start an install; follow it with `pluginOp(id)` / `waitPluginOp` */
  installPlugin(body: PluginInstallBody) {
    return this.req<{ op: PluginOp }>('POST', '/api/plugins/install', body).then((r) => r.op)
  }
  /** reinstall from the recorded source (git: same ref or the remote HEAD, or `ref`) */
  updatePlugin(name: string, ref?: string) {
    return this.req<{ op: PluginOp }>('POST', `/api/plugins/${encodeURIComponent(name)}/update`, ref ? { ref } : {}).then((r) => r.op)
  }
  /** uninstall (the installed copy and its record; never the source folder) */
  removePlugin(name: string) {
    return this.req<{ removed: string }>('DELETE', `/api/plugins/${encodeURIComponent(name)}`)
  }
  pluginOp(id: string) {
    return this.req<PluginOp>('GET', `/api/plugins/ops/${encodeURIComponent(id)}`)
  }
  pluginOps() {
    return this.req<PluginOpsResponse>('GET', '/api/plugins/ops')
  }
  /** Poll an install / update until it finishes; `onUpdate` sees every new state. Resolves with the final op (done or failed). */
  async waitPluginOp(op: PluginOp, onUpdate?: (op: PluginOp) => void, o: { intervalMs?: number; signal?: AbortSignal } = {}): Promise<PluginOp> {
    let cur = op
    let seen = -1
    for (;;) {
      if (cur.steps.length !== seen || cur.status !== 'running') {
        seen = cur.steps.length
        onUpdate?.(cur)
      }
      if (cur.status !== 'running') return cur
      if (o.signal?.aborted) throw new Error('aborted')
      await new Promise((r) => setTimeout(r, o.intervalMs ?? 150))
      cur = await this.pluginOp(cur.id)
    }
  }
  /** saved provider connections (never includes keys) */
  connections() {
    return this.req<ConnectionsResponse>('GET', '/api/connections')
  }
  addConnection(body: ConnectionBody) {
    return this.req<{ connection: ConnectionSummary }>('POST', '/api/connections', body)
  }
  updateConnection(id: string, body: ConnectionBody) {
    return this.req<{ connection: ConnectionSummary }>('PATCH', `/api/connections/${encodeURIComponent(id)}`, body)
  }
  removeConnection(id: string) {
    return this.req<{ removed: string }>('DELETE', `/api/connections/${encodeURIComponent(id)}`)
  }
  /** list the endpoint's models with the saved settings (latency + error hint) */
  /** check a key before it is saved (nothing is stored) */
  probeConnectionKey(id: string, key?: string) {
    return this.req<ProbeKeyResponse>('POST', `/api/connections/${encodeURIComponent(id)}/probe-key`, key ? { key } : {})
  }
  testConnection(id: string) {
    return this.req<ConnectionTestResponse>('POST', `/api/connections/${encodeURIComponent(id)}/test`, {})
  }
  checkConnectionModel(id: string, model: string, signal?: AbortSignal) {
    return this.req<import('@ode/server').ModelCheckResponse>('POST', `/api/connections/${encodeURIComponent(id)}/model-check`, { model }, signal)
  }
  /** what a self-hosted server says about itself (kind, context length, refused thinking switches) */
  connectionServerInfo(id: string, o: { model?: string; fresh?: boolean } = {}) {
    const q = new URLSearchParams({ ...(o.model ? { model: o.model } : {}), ...(o.fresh ? { fresh: '1' } : {}) }).toString()
    return this.req<ServerInfoResponse>('GET', `/api/connections/${encodeURIComponent(id)}/server-info${q ? `?${q}` : ''}`)
  }
  /** fetch the model list and merge it into the connection (toggles kept) */
  refreshConnectionModels(id: string) {
    return this.req<ConnectionTestResponse>('POST', `/api/connections/${encodeURIComponent(id)}/refresh`, {})
  }
  /** today's spend vs the daily limit */
  spendLimit() {
    return this.req<SpendLimitResponse>('GET', '/api/spend-limit')
  }
  setSpendLimit(o: SpendLimitBody) { return this.req<SpendLimitResponse>('PUT', '/api/spend-limit', o) }
  answerTurnBudget(id: string, answer: 'continue' | 'stop') { return this.req<{ ok: true }>('POST', `/api/sessions/${encodeURIComponent(id)}/turn-budget`, { answer }) }
  /** Project-scoped activity only. Never opens another chat or submits queued work. */
  workBackground(id: string, signal?: AbortSignal) {
    return this.req<{ items: import('@ode/server').WorkBackgroundItem[] }>('GET', '/api/sessions/' + encodeURIComponent(id) + '/work-background', undefined, signal)
  }
  controlTurn(id: string, turnId: string, action: 'pause' | 'resume' | 'stop') {
    return this.req<{ ok: true }>('POST', `/api/sessions/${encodeURIComponent(id)}/turn-control`, { turnId, action })
  }
  /** Step cap for chats (0 = no limit) and for bots / scheduled runs; sub-agents at once (0 = automatic). */
  stepLimit() { return this.req<import('@ode/server').StepLimitView>('GET', '/api/step-limit') }
  setStepLimit(o: { maxSteps?: number; subagentParallel?: number }) { return this.req<import('@ode/server').StepLimitView>('PUT', '/api/step-limit', o) }
  /** the language the agent replies in (`cwd`: what sessions in that folder use) */
  replyLanguage(cwd?: string) {
    return this.req<ReplyLanguageResponse>('GET', `/api/reply-language${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** save the reply language (~/.ode/settings.json) and/or report the app's interface language */
  setReplyLanguage(o: ReplyLanguageBody, cwd?: string) {
    return this.req<ReplyLanguageResponse>('PUT', `/api/reply-language${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`, o)
  }
  /** custom instructions (~/.ode/AGENTS.md) every session gets */
  instructions() {
    return this.req<InstructionsResponse>('GET', '/api/instructions')
  }
  /** empty text removes the file */
  setInstructions(text: string) {
    return this.req<InstructionsResponse>('PUT', '/api/instructions', { text })
  }
  /** the code index (RepoMap / code tools) of `cwd`: what's held, the cache file, workers */
  codeIndex(cwd: string) {
    return this.req<CodeIndexResponse>('GET', `/api/code-index?cwd=${encodeURIComponent(cwd)}`)
  }
  /** forget `cwd`'s index and build it again from scratch */
  rebuildCodeIndex(cwd: string) {
    return this.req<CodeIndexResponse>('POST', '/api/code-index/rebuild', { cwd })
  }
  /** start loading `cwd`'s index in the background (a coding chat opened the project); returns at once */
  warmCodeIndex(cwd: string) {
    return this.req<CodeIndexWarmResponse>('POST', '/api/code-index/warm', { cwd })
  }
  /** delete `cwd`'s cached index, or with `'all'` every cached folder (code is never touched) */
  clearCodeIndex(cwd: string | 'all') {
    return this.req<CodeIndexClearResponse>('DELETE', cwd === 'all' ? '/api/code-index?all=1' : `/api/code-index?cwd=${encodeURIComponent(cwd)}`)
  }
  /** language servers — known ones (found for `cwd`?), running, recent failures, auto-diagnostics */
  lspStatus(cwd?: string) {
    return this.req<LspStatusResponse>('GET', `/api/lsp${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** start / restart server `id` for folder `root` (`cwd` = the folder the page shows) */
  lspAction(action: 'start' | 'restart', b: { id: string; root: string; cwd?: string }): Promise<LspActionResponse>
  /** stop servers (one: id + root; a folder's: root; all: nothing) */
  lspAction(action: 'stop', b?: { id?: string; root?: string; cwd?: string }): Promise<LspActionResponse>
  lspAction(action: 'start' | 'restart' | 'stop', b: { id?: string; root?: string; cwd?: string } = {}) {
    return this.req<LspActionResponse>('POST', `/api/lsp/${action}`, b)
  }
  /** turn the language-server check after edits on/off (saved in ~/.ode/settings.json) */
  setAutoDiagnostics(on: boolean, cwd?: string) {
    return this.req<LspStatusResponse>('PUT', '/api/lsp/settings', { autoDiagnostics: on, ...(cwd ? { cwd } : {}) })
  }
  /** errors only or errors and warnings (saved in ~/.ode/settings.json) */
  setAutoDiagnosticsLevel(level: 'errors' | 'warnings', cwd?: string) {
    return this.req<LspStatusResponse>('PUT', '/api/lsp/settings', { autoDiagnosticsLevel: level, ...(cwd ? { cwd } : {}) })
  }
  /** OS sandbox support and what new sessions in `cwd` get */
  /** `/refine`: review this chat (masked first) and queue at most three lesson candidates */
  refine(id: string, b: RefineBody = {}) {
    return this.req<RefineResponse>('POST', `/api/sessions/${id}/refine`, b)
  }
  refineSettings() {
    return this.req<RefineSettingsResponse>('GET', '/api/refine')
  }
  setRefineSettings(b: { enabled?: boolean; autoSuggest?: boolean }) {
    return this.req<RefineSettingsResponse>('PUT', '/api/refine', b)
  }
  /** the local masking model proxy (127.0.0.1 only, token, off by default) */
  proxy() {
    return this.req<ProxyResponse>('GET', '/api/proxy')
  }
  setProxy(b: ProxyPutBody) {
    return this.req<ProxyResponse>('PUT', '/api/proxy', b)
  }
  // ---- ode optimize / harness evolution ----
  selfImprove() {
    return this.req<SelfImproveResponse>('GET', '/api/self-improve')
  }
  setSelfImprove(b: SelfImprovePutBody) {
    return this.req<SelfImproveResponse>('PUT', '/api/self-improve', b)
  }
  evalSets() {
    return this.req<{ evalsets: EvalSetSummary[] }>('GET', '/api/evalsets')
  }
  evalSet(name: string) {
    return this.req<EvalSetResponse>('GET', `/api/evalsets/${encodeURIComponent(name)}`)
  }
  saveEvalSet(name: string, tasks: unknown) {
    return this.req<EvalSetResponse>('PUT', `/api/evalsets/${encodeURIComponent(name)}`, { tasks })
  }
  deleteEvalSet(name: string) {
    return this.req<{ ok: boolean }>('DELETE', `/api/evalsets/${encodeURIComponent(name)}`)
  }
  /** what a run would cost; nothing runs */
  estimateOptimize(b: OptimizeBody) {
    return this.req<EstimateResponse>('POST', '/api/optimize/estimate', b)
  }
  /** start a run (needs `confirm: true` after the estimate was shown) */
  startOptimize(b: OptimizeBody & { confirm: true }) {
    return this.req<OptimizeRunSummary>('POST', '/api/optimize/runs', b)
  }
  optimizeRuns() {
    return this.req<OptimizeRunsResponse>('GET', '/api/optimize/runs')
  }
  optimizeRun(id: string) {
    return this.req<OptimizeRun>('GET', `/api/optimize/runs/${id}`)
  }
  optimizeOp(id: string, op: 'stop' | 'approve' | 'reject' | 'rollback', b: { force?: boolean } = {}) {
    return this.req<OptimizeRunSummary>('POST', `/api/optimize/runs/${id}/${op}`, b)
  }
  estimateEvolve(b: EvolveBody) {
    return this.req<EstimateResponse>('POST', '/api/evolve/estimate', b)
  }
  startEvolve(b: EvolveBody & { confirm: true }) {
    return this.req<{ run: string; estimate: EstimateResponse['estimate'] }>('POST', '/api/evolve/runs', b)
  }
  evolve() {
    return this.req<EvolveResponse>('GET', '/api/evolve')
  }
  evolveDiff(commit: string) {
    return this.req<EvolveDiffResponse>('GET', `/api/evolve/diff/${commit}`)
  }
  stopEvolve() {
    return this.req<{ ok: true }>('POST', '/api/evolve/stop')
  }
  /** install a reviewed generation as the ode-harness plugin (default: the newest) */
  adoptHarness(commit?: string) {
    return this.req<Adoption>('POST', '/api/evolve/adopt', commit ? { commit } : {})
  }
  /** switch back to what was installed before the last adoption */
  revertHarness() {
    return this.req<{ restored?: string; removed: boolean }>('POST', '/api/evolve/revert')
  }
  resetEvolve(commit: string) {
    return this.req<{ head: string }>('POST', '/api/evolve/reset', { commit })
  }

  /** enterprise / intranet mode: the policy in effect, locked fields, at-rest encryption, blocked connections */
  enterprise() {
    return this.req<EnterpriseResponse>('GET', '/api/enterprise')
  }
  /** save the user's part of the enterprise policy (fields the administrator locked answer 403) and re-apply it */
  setEnterprise(b: EnterprisePutBody) {
    return this.req<EnterpriseResponse>('PUT', '/api/enterprise', b)
  }
  sandbox(cwd?: string) {
    return this.req<SandboxResponse>('GET', `/api/sandbox${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)
  }
  /** sandbox mode / network in ~/.ode/settings.json (idle sessions pick it up on their next message) */
  setSandbox(o: SandboxBody) {
    return this.req<{ mode: NonNullable<SandboxBody['mode']>; network?: boolean; source: SandboxResponse['source'] }>('PUT', '/api/sandbox', o)
  }
  /** sub-agent roles a session in this workspace can hand work to */
  roles(cwd: string) {
    return this.req<RolesResponse>('GET', `/api/roles?cwd=${encodeURIComponent(cwd)}`)
  }
  /** pin a sub-agent model for a role in Settings (null = back to the role default; "inherit" = follow the main model) */
  setRoleModel(role: string, model: string | null) {
    return this.req<{ role: string; model: string | null; agentModels: Record<string, string> }>('PUT', `/api/roles/${encodeURIComponent(role)}/model`, { model })
  }
  /** speed-ups for models on a local server, and the image size limit */
  localModels() {
    return this.req<LocalModelsResponse>('GET', '/api/local-models')
  }
  /** change local model speed-ups (null = back to the default) */
  setLocalModels(patch: LocalModelsBody) {
    return this.req<LocalModelsResponse>('PUT', '/api/local-models', patch)
  }
  /** the model that describes images for text-only models (null turns the relay off) */
  setVisionRelay(model: string | null) {
    return this.req<{ model: string | null }>('PUT', '/api/vision/relay', { model })
  }
  /** read-only project profile and repo-derived starter prompts for the new-session screen */
  workspace(cwd: string) {
    return this.req<WorkspaceResponse>('GET', `/api/workspace?cwd=${encodeURIComponent(cwd)}`)
  }
  /** workspace files and folders for `@` mentions */
  files(cwd: string) {
    return this.req<FilesResponse>('GET', `/api/files?cwd=${encodeURIComponent(cwd)}`)
  }
  /** one workspace file for the read-only code peek (secret files, deny rules and paths outside the workspace come back ok:false) */
  file(cwd: string, file: string) {
    return this.req<FilePeekResponse>('GET', `/api/file?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(file)}`)
  }
  /** size + mtime of a peekable file, for noticing edits made outside the agent */
  fileStat(cwd: string, file: string) {
    return this.req<FileStatResponse>('GET', `/api/file/stat?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(file)}`)
  }
  /** text search in a workspace (literal unless `regex`; secret files and Read deny rules are left out) */
  /** `context` lines around each hit (0..5); `signal` aborts the request and the server stops ripgrep */
  searchFiles(cwd: string, q: string, o: { regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; include?: string; exclude?: string; context?: number; signal?: AbortSignal } = {}) {
    const p = new URLSearchParams({ cwd, q })
    if (o.context) p.set('ctx', String(o.context))
    if (o.regex) p.set('regex', '1')
    if (o.caseSensitive) p.set('case', '1')
    if (o.wholeWord) p.set('word', '1')
    if (o.include) p.set('include', o.include)
    if (o.exclude) p.set('exclude', o.exclude)
    return this.req<SearchFilesResponse>('GET', `/api/search/files?${p}`, undefined, o.signal)
  }
  /** sub-agents (Task calls) a session started, oldest first */
  agents(id: string) {
    return this.req<SubagentSummary[]>('GET', `/api/sessions/${id}/agents`)
  }
  /** one sub-agent's own transcript */
  agentTranscript(id: string, childId: string) {
    return this.req<SubagentTranscript>('GET', `/api/sessions/${id}/agents/${childId}`)
  }
  createSession(b: CreateSessionBody) {
    return this.req<SessionDetail>('POST', '/api/sessions', b)
  }
  /** the models (and thinking levels) a chat can switch to */
  modelChoices() {
    return this.req<ModelChoicesResponse>('GET', '/api/model-choices')
  }
  getSession(id: string) {
    return this.req<SessionDetail>('GET', `/api/sessions/${id}`)
  }
  /** A window owns its own short-lived browser views. No tokens in URLs or local storage. */
  livePreview(id: string, request: import('@ode/server').LiveRequest, signal?: AbortSignal) {
    const client = this.previewClient ??= globalThis.crypto.randomUUID()
    return this.req<import('@ode/server').LiveResponse>('POST',
      `/api/sessions/${encodeURIComponent(id)}/live-preview`, { client, request }, signal)
  }
  /** Other eligible project chats. Fetch only when the user chooses general tasks. */
  workHistory(id: string) {
    return this.req<{ items: import('@ode/server').WorkHistoryItem[] }>('GET', `/api/sessions/${id}/work-history`)
  }
  /** Search only eligible project work receipts. No user prompt is sent. */
  workLibrary(id: string, o: import('@ode/server').WorkLibraryQuery & { signal?: AbortSignal } = {}) {
    return this.req<import('@ode/server').WorkLibraryPage>('POST', `/api/sessions/${id}/work-library`,
      { q: o.q, limit: o.limit, offset: o.offset }, o.signal)
  }
  workLessons(id: string, signal?: AbortSignal) {
    return this.req<import('@ode/server').WorkLessonPage>('GET', `/api/sessions/${id}/work-lessons`, undefined, signal)
  }
  saveWorkLesson(id: string, change: import('@ode/server').WorkLessonChange) {
    return this.req<import('@ode/server').WorkLessonPage>('POST', `/api/sessions/${id}/work-lessons`, change)
  }
  workBaselines(id: string, signal?: AbortSignal) {
    return this.req<import('@ode/server').WorkBaselinePage>('GET', `/api/sessions/${id}/work-baselines`, undefined, signal)
  }
  saveWorkBaseline(id: string, change: import('@ode/server').WorkBaselineChange) {
    return this.req<import('@ode/server').WorkBaselinePage>('POST', `/api/sessions/${id}/work-baselines`, change)
  }
  checkWorkFile(id: string, reference: string, path: string, signal?: AbortSignal) {
    return this.req<{ state: import('@ode/server').WorkFileState }>('POST',
      `/api/sessions/${id}/work-library/check`, { reference, path }, signal)
  }
  previewWorkFile(id: string, reference: string, path: string, digest: string,
    opts: { page?: number; sheet?: string; signal?: AbortSignal } = {}) {
    return this.req<import('@ode/server').WorkFilePreview>('POST', `/api/sessions/${id}/work-library/preview`,
      { reference, path, digest, page: opts.page, sheet: opts.sheet }, opts.signal)
  }
  updateSession(id: string, b: UpdateSessionBody) {
    return this.req<SessionDetail>('PATCH', `/api/sessions/${id}`, b)
  }

  /**
   * Send a message. Idle: starts a turn. Busy: without `delivery` the server answers 409; with `queue` it
   * runs after the turn, with `steer` it is added before the turn's next model call (`pending` says which).
   * `o.remember: false` skips memory suggestions. `o.team` applies only to this turn.
   */
  async send(id: string, text: string, delivery?: 'queue' | 'steer', attachments?: SendBody['attachments'], o: Pick<SendBody, 'remember' | 'team' | 'developHead' | 'liveBase' | 'visual' | 'visualRecipient' | 'workResume' | 'workRetry' | 'workResearch' | 'workLong' | 'workMode' | 'planFirst'> = {}) {
    if (o.planFirst !== undefined && (await this.config()).planFirstTurns !== true) {
      throw new ApiError(409, 'This server cannot enforce plan-first turns.', 'planning_unavailable')
    }
    // Capabilities may have changed since the desktop preview. Never silently downgrade a one-shot request.
    const { team, developHead, liveBase, visual, workResume, workRetry, workResearch, workLong, workMode } = o
    if (visual !== undefined && (team !== 'develop' || !liveBase || !visual || visual.entry !== liveBase.entry))
      throw new ApiError(400, 'Select the current development preview for visual verification.', 'visual_invalid')
    if (liveBase !== undefined && (delivery !== undefined || o.planFirst !== undefined ||
        (team !== undefined && team !== 'develop') || !(await this.config()).livePreview)) {
      throw new ApiError(409, 'Start an immediate chat or development turn on a server with live preview.', 'live_unavailable')
    }
    if (workMode !== undefined && (team !== 'work' || workRetry !== undefined || (workMode !== 'quick' && workMode !== 'council') ||
        (workMode === 'quick' && (workLong !== undefined || workResearch !== undefined || workResume !== undefined ||
          /(?:https?|ftp):\/\/|\bwww\./i.test(text))))) {
      throw new ApiError(400, 'Invalid work mode or incompatible task options.', 'work_mode_invalid')
    }
    if (workResume !== undefined && (team !== 'work' || typeof workResume !== 'string')) {
      throw new ApiError(400, 'Only a general task can reuse prior work.', 'work_resume_invalid')
    }
    if (workLong !== undefined && (team !== 'work' || workLong !== true || workRetry !== undefined)) {
      throw new ApiError(400, 'Long work requires a fresh general task.', 'work_long_invalid')
    }
    if (workRetry !== undefined && (team !== 'work' || workResume !== undefined || workResearch !== undefined)) {
      throw new ApiError(400, 'Choose an interrupted task without other work options.', 'work_retry_invalid')
    }
    if (workResearch !== undefined && (team !== 'work' || workResearch !== true)) {
      throw new ApiError(400, 'Only a general task can request research.', 'work_research_invalid')
    }
    if (team !== undefined) {
      const config = await this.config()
      if (config.teamTurns !== true || (team === 'dynamic' && config.dynamicTeamTurns !== true) ||
          (team === 'develop' && config.developTeamTurns !== true) ||
          (visual !== undefined && config.visualChecks !== true) ||
          ((visual?.stack || visual?.vision || visual?.repairLimit !== undefined) && config.visualRuntime !== true) ||
          (workResume?.includes(':') && config.workHistory !== true) ||
          (workResume?.split(':').length === 3 && config.workLibrary !== true) ||
          (workRetry !== undefined && config.workRetry !== true) ||
          (workResearch !== undefined && config.workResearch !== true) ||
          (workLong !== undefined && config.workLong !== true) ||
          (workMode !== undefined && config.workModes !== true) ||
          (team === 'work' && config.workTeamTurns !== true)) {
        throw new ApiError(409, 'This agent server does not support team turns.', 'team_unavailable')
      }
    }
    return this.req<SendResponse>('POST', `/api/sessions/${id}/messages`, {
      text,
      ...(delivery ? { delivery } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(o.remember === false ? { remember: false } : {}),
      ...(team !== undefined ? { team } : {}),
      ...(developHead !== undefined ? { developHead } : {}),
      ...(liveBase !== undefined ? { liveBase: { entry: liveBase.entry, digest: liveBase.digest, ...(liveBase.stack && { stack: liveBase.stack }) } } : {}),
      ...(visual !== undefined ? { visual } : {}),
      ...(visual?.vision && o.visualRecipient ? { visualRecipient: o.visualRecipient } : {}),
      ...(workResume !== undefined ? { workResume } : {}),
      ...(workRetry !== undefined ? { workRetry } : {}),
      ...(workResearch !== undefined ? { workResearch } : {}),
      ...(workLong !== undefined ? { workLong } : {}),
      ...(workMode !== undefined ? { workMode } : {}),
      ...(o.planFirst !== undefined ? { planFirst: o.planFirst } : {}),
    })
  }
  /**
   * ask a side question about the chat; it is not added to the chat and works while a turn runs.
   * `onDelta` gets the answer as it streams; resolves with the full answer, rejects with ApiError on failure.
   */
  async sideChat(id: string, body: SideChatBody, opts: { onDelta?: (text: string) => void; signal?: AbortSignal } = {}) {
    const res = await this.fetchImpl(`${this.baseUrl}/api/sessions/${id}/side-chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: opts.signal,
    })
    if (!res.ok || !res.body) {
      const json = (await res.json().catch(() => ({}))) as any
      throw new ApiError(res.status, json.error ?? res.statusText, typeof json.code === 'string' ? json.code : undefined)
    }
    let end: Extract<SideChatStreamEvent, { type: 'done' }> | undefined
    let failure: string | undefined
    let text = ''
    const parser = new SSEParser((m) => {
      if (m.event !== 'message' || !m.data) return
      const e = JSON.parse(m.data) as SideChatStreamEvent
      if (e.type === 'delta') {
        text += e.text
        opts.onDelta?.(e.text)
      } else if (e.type === 'done') end = e
      else if (e.type === 'error') failure = e.error
    })
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        parser.push(value)
      }
    } catch (e) {
      if (!opts.signal?.aborted) throw e
    }
    if (failure) throw new ApiError(502, failure)
    if (end) return end
    if (opts.signal?.aborted) return { type: 'done' as const, text, model: '', aborted: true }
    throw new ApiError(502, 'the side answer ended early')
  }
  /** edit a pending message's text, or move it between steer and queue */
  updateQueued(id: string, itemId: string, b: UpdateQueueBody) {
    return this.req<QueueItem>('PATCH', `/api/sessions/${id}/queue/${itemId}`, b)
  }
  removeQueued(id: string, itemId: string) {
    return this.req<{ ok: true }>('DELETE', `/api/sessions/${id}/queue/${itemId}`)
  }
  /** deliver a pending message now: steer the running turn, or start a turn when idle */
  sendQueued(id: string, itemId: string) {
    return this.req<QueueItem | { ok: true }>('POST', `/api/sessions/${id}/queue/${itemId}/send`)
  }
  answer(id: string, requestId: string, b: PermissionAnswerBody) {
    return this.req<{ ok: true }>('POST', `/api/sessions/${id}/permissions/${requestId}`, b)
  }
  /** answer a pending `question.request` (AskUserQuestion); 400 when the reply doesn't fit the questions */
  answerQuestion(id: string, requestId: string, b: QuestionAnswerBody) {
    return this.req<{ ok: true }>('POST', `/api/sessions/${id}/questions/${requestId}`, b)
  }
  /** copy a session into a new one, up to (not including) the user message at `b.index`; omit it to copy everything */
  /** run the saved plan (switches the session to `mode` and starts the turn) */
  executePlan(id: string, mode: ExecutePlanBody['mode'] = 'default') {
    return this.req<ExecutePlanResponse>('POST', `/api/sessions/${id}/plan/execute`, { mode } satisfies ExecutePlanBody)
  }

  /** start a goal run (work, then bounded acceptance rounds) */
  startGoal(id: string, b: StartGoalBody) {
    return this.req<StartGoalResponse>('POST', `/api/sessions/${id}/goal`, b)
  }

  fork(id: string, b: ForkBody = {}) {
    return this.req<ForkResponse>('POST', `/api/sessions/${id}/fork`, b)
  }
  compact(id: string, b: CompactBody = {}) {
    return this.req<{ ok: true }>('POST', `/api/sessions/${id}/compact`, b)
  }
  /** rename a session (1–200 characters) */
  rename(id: string, title: string) {
    return this.updateSession(id, { title })
  }
  /** pin to the top of the list (un-archives) or unpin */
  pin(id: string, pinned = true) {
    return this.updateSession(id, { pinned })
  }
  /** move into "Archived" (unpins) or back into the main list */
  archive(id: string, archived = true) {
    return this.updateSession(id, { archived })
  }
  /** keep a chat out of past chats (other chats' PastChats never find or open it), or let it be found again */
  keepOutOfPastChats(id: string, keep = true) {
    return this.updateSession(id, { keepOutOfPastChats: keep })
  }
  /** this chat's own memory / lessons switches (true / false; null follows the setting again) */
  setChatLearning(id: string, b: { memory?: boolean | null; experience?: boolean | null }) {
    return this.updateSession(id, b)
  }
  /** the conversation as Markdown or JSON, with a suggested file name */
  /** every message of one session matching `q` (find-in-session) */
  searchSession(id: string, q: string) {
    return this.req<SessionSearchResponse>('GET', `/api/sessions/${id}/search?q=${encodeURIComponent(q)}`)
  }
  /** an image a tool returned in this session; throws ApiError 404/410 when it isn't one or is gone */
  async toolImage(sessionId: string, file: string): Promise<Blob> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/image?path=${encodeURIComponent(file)}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    })
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as any
      throw new ApiError(res.status, json.error ?? res.statusText, typeof json.code === 'string' ? json.code : undefined)
    }
    return res.blob()
  }
  /** the session's permission audit trail (who allowed what, when), oldest first */
  permissionAudit(id: string, o: AuditPageQuery = {}) {
    return this.req<PermissionAuditResponse>('GET', `/api/sessions/${id}/permissions${auditPageQs(o)}`)
  }

  /** the permission audit trail of every chat (newest `limit`, oldest first) with chat titles */
  permissionAuditAll(o: number | AuditPageQuery = {}) {
    return this.req<PermissionAuditAllResponse>('GET', `/api/permissions${auditPageQs(typeof o === 'number' ? { limit: o } : o)}`)
  }

  /** the permission rules in force for this chat, with where each comes from */
  permissionRules(id: string) {
    return this.req<PermissionRulesResponse>('GET', `/api/sessions/${id}/permissions/rules`)
  }
  /** what would happen if the agent ran `command` in this chat now (nothing is run) */
  permissionCheck(id: string, body: PermissionCheckBody) {
    return this.req<PermissionCheckResponse>('POST', `/api/sessions/${id}/permissions/check`, body)
  }

  /** add, remove or edit (remove + add) one permission rule; every open chat it applies to uses it from its next tool call */
  changePermissionRules(id: string, body: PermissionRuleChangeBody) {
    return this.req<PermissionRuleChangeResponse>('POST', `/api/sessions/${id}/permissions/rules/change`, body)
  }

  exportSession(id: string, format: 'markdown' | 'json' = 'markdown') {
    return this.req<ExportResponse>('GET', `/api/sessions/${id}/export?format=${format}`)
  }
  /** background shell jobs of a session (Bash run_in_background) */
  jobs(id: string) {
    return this.req<JobInfo[]>('GET', `/api/sessions/${id}/jobs`)
  }
  /** a job's output from absolute offset `since` (default 0); pass `next` back to page or poll */
  jobOutput(id: string, jobId: string, since = 0) {
    return this.req<JobOutputResponse>('GET', `/api/sessions/${id}/jobs/${jobId}/output?since=${since}`)
  }
  /** stop a background job (its whole process group) */
  killJob(id: string, jobId: string) {
    return this.req<JobInfo>('POST', `/api/sessions/${id}/jobs/${jobId}/kill`)
  }
  /** background helpers of a session */
  helpers(id: string) {
    return this.req<HelperInfo[]>('GET', `/api/sessions/${id}/helpers`)
  }
  /** stop a running background helper; resolves with its final state */
  stopHelper(id: string, helperId: string) {
    return this.req<HelperInfo>('POST', `/api/sessions/${id}/helpers/${helperId}/stop`)
  }
  /** send a steering message to a running helper (reaches it before its next model call) */
  steerHelper(id: string, helperId: string, text: string) {
    return this.req<HelperInfo>('POST', `/api/sessions/${id}/helpers/${helperId}/steer`, { text })
  }
  /** auto-continue setting (an idle chat folds finished helpers' reports in on its own; default off) */
  helperSettings() {
    return this.req<{ autoContinue: boolean }>('GET', '/api/helpers/settings')
  }
  setHelperAutoContinue(autoContinue: boolean) {
    return this.req<{ autoContinue: boolean }>('PUT', '/api/helpers/settings', { autoContinue })
  }
  /** "Not now" on the Continue card */
  dismissInterrupted(id: string) {
    return this.req<DismissInterruptedResponse>('POST', `/api/sessions/${id}/interrupted/dismiss`)
  }
  abort(id: string) {
    return this.req<{ ok: true; wasBusy: boolean }>('POST', `/api/sessions/${id}/abort`)
  }

  /**
   * cross-session activity (turn started, waiting on the user, resumed, finished) for notifications.
   * `onOpen` fires once the stream is connected.
   */
  activity(onEvent: (e: ActivityEvent) => void, opts: { onOpen?: () => void } = {}): Subscription {
    return openSseSubscription({
      url: `${this.baseUrl}/api/activity`,
      token: this.token,
      fetchImpl: this.fetchImpl,
      errorText: 'activity stream failed',
      onMessage: (m) => {
        if (m.event === 'hello') return opts.onOpen?.()
        if (m.event !== 'message' || !m.data) return
        onEvent(JSON.parse(m.data))
      },
    })
  }

  /** Subscribe to a session's event stream. `hello` is delivered first. */
  subscribe(id: string, onEvent: (e: WireEvent) => void, opts: { since?: number } = {}): Subscription {
    const onReady = trackOpeningStream(this.openingStreams, id)
    return openSseSubscription({
      url: `${this.baseUrl}/api/sessions/${id}/events${opts.since ? `?since=${opts.since}` : ''}`,
      token: this.token,
      fetchImpl: this.fetchImpl,
      errorText: 'event stream failed',
      onReady,
      onMessage: (m) => {
        if (m.event !== 'message' || !m.data) return
        onEvent(JSON.parse(m.data))
      },
    })
  }
}

/** which page of the permission audit to read: the newest `limit` decisions strictly before `until` (ms). */
export interface AuditPageQuery {
  limit?: number
  until?: number
}

function auditPageQs(o: AuditPageQuery): string {
  const q = new URLSearchParams()
  if (o.limit) q.set('limit', String(o.limit))
  if (o.until !== undefined && Number.isFinite(o.until)) q.set('until', String(Math.floor(o.until)))
  const s = q.toString()
  return s ? `?${s}` : ''
}
