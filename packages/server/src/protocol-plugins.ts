import type { PluginCapabilities } from '@ode/core'
// hooks, skills, plugins, marketplaces, roles, local models (BL-342)

/** POST /api/hooks/disabled */
export interface HooksDisabledBody {
  cwd: string
  disabled: boolean
}

export interface SkillSummary {
  name: string
  description: string
  path: string
  root?: string
  /** BL-080 plugin skill */
  plugin?: string
}

/** GET /api/plugins[?cwd=] (BL-080) */
export interface PluginSummary {
  name: string
  version: string
  description: string
  source: string
  commit?: string
  installedAt: string
  enabled: boolean
  status: 'enabled' | 'disabled' | 'modified' | 'missing' | 'invalid'
  problem?: string
  disabledSkills: string[]
  skills: string[]
  commands: string[]
  agents: string[]
  mcpServers: string[]
  hasHooks: boolean
  /** BL-080c hooks trust state */
  hooks: 'none' | 'untrusted' | 'trusted' | 'changed'
  hookCommands: Array<{ event: string; matcher?: string; command: string; supported?: boolean }>
  /** BL-080c content digest */
  digest: string
  missingEnv: string[]
  author?: string
  homepage?: string
  license?: string
  keywords: string[]
  examples: string[]
  skillInfo: Array<{ name: string; description: string; enabled: boolean }>
  commandInfo: Array<{ name: string; description: string; argumentHint?: string }>
  agentInfo: Array<{ name: string; description: string; tools: string[] }>
  errors: string[]
  /** BL-080e */
  marketplace?: string
  updateAvailable?: boolean
  catalogVersion?: string
}
/** GET /api/marketplaces (BL-080e): an added plugin catalog */
export interface MarketplaceSummary {
  name: string
  type: 'path' | 'git' | 'index'
  /** folder, git URL[#ref], or public index path/URL (BL-385) */
  source: string
  commit?: string
  description?: string
  owner?: string
  /** how many plugins the catalog lists */
  plugins: number
  problem?: string
  addedAt: string
  updatedAt: string
}
export interface MarketplacesResponse {
  marketplaces: MarketplaceSummary[]
  /** BL-381: user removed the shipped hi-starters catalog; Browse can offer Restore */
  starterDismissed?: boolean
}
/** POST /api/marketplaces: a folder (absolute or ~), a git URL (`url#ref`), GitHub `owner/repo`, or a public index file/URL (BL-385) */
export interface MarketplaceAddBody {
  source: string
  ref?: string
  force?: boolean
}
/** GET /api/marketplaces/plugins[?q=&market=]: one plugin a catalog lists, with install state */
export interface MarketplacePlugin {
  id: string
  name: string
  marketplace: string
  description: string
  version?: string
  author?: string
  category?: string
  keywords: string[]
  homepage?: string
  license?: string
  source: string
  /** BL-385 digest */
  digest?: string
  installed?: { version?: string; status: PluginSummary['status']; marketplace?: string }
  updateAvailable: boolean
  capabilities?: PluginCapabilities
}
export interface MarketplacePluginsResponse {
  plugins: MarketplacePlugin[]
  errors: Array<{ marketplace: string; error: string }>
}
/** POST /api/plugins/:name/enabled (BL-081): the whole plugin, or one skill (short name) */
export interface PluginEnabledBody {
  enabled: boolean
  skill?: string
}
/** POST /api/plugins/preview and /install (BL-080b): a local folder (absolute or ~), a git URL (`url#ref`), or `name@marketplace` (BL-080e) */
export interface PluginInstallBody {
  source: string
  ref?: string
  /** expected `sha256:…` digest (install only) */
  digest?: string
  /** replace an installed plugin with the same name */
  force?: boolean
  /** BL-080c: trust (and run) the hooks it ships, pinned to the installed files */
  trustHooks?: boolean
}
/** POST /api/plugins/:name/trust (BL-080c): trust or stop trusting a plugin's hooks. `digest` = the files you reviewed */
export interface PluginTrustBody {
  trusted: boolean
  digest?: string
}
/** POST /api/plugins/preview: what installing the source would add (nothing is installed or run) */
export interface PluginPreviewResponse {
  name: string
  version?: string
  description: string
  author?: string
  license?: string
  /** local path, or git URL[#ref] */
  source: string
  commit?: string
  digest: string
  files: number
  skills: Array<{ name: string; description: string }>
  commands: Array<{ name: string; description: string; argumentHint?: string }>
  agents: Array<{ name: string; description: string }>
  mcpServers: string[]
  /** hook commands the plugin ships; they only run once trusted (BL-080c) */
  hookCommands: Array<{ event: string; matcher?: string; command: string; supported?: boolean }>
  missingEnv: string[]
  errors: string[]
  /** already installed under that name (install needs force; update is the usual path) */
  installed?: { version?: string; commit?: string; source: string; digest: string; sameDigest: boolean }
}
export type PluginOpStep = 'fetch' | 'checkout' | 'read' | 'copy' | 'verify' | 'save'
/** A running or finished install / update (BL-080b); poll GET /api/plugins/ops/:id */
export interface PluginOp {
  id: string
  kind: 'install' | 'update'
  /** the source (install) or the plugin name (update) */
  target: string
  /** plugin name once known */
  name?: string
  status: 'running' | 'done' | 'failed'
  /** steps reached so far, in order; the last one is current while running */
  steps: Array<{ step: PluginOpStep; label: string; message: string; at: string }>
  /** the steps this op goes through (git sources include fetch + checkout) */
  plan: PluginOpStep[]
  startedAt: string
  finishedAt?: string
  error?: string
  /** done: the installed plugin, and what it replaced */
  plugin?: PluginSummary
  replaced?: boolean
  previous?: { version?: string; commit?: string }
}
export interface PluginOpsResponse {
  ops: PluginOp[]
}
/** GET /api/roles?cwd= (BL-081): sub-agent roles a session in that workspace can use */
export interface RoleSummary {
  name: string
  description: string
  source: 'builtin' | 'user' | 'project' | 'plugin'
  plugin?: string
  tools: string[]
  /** the role's own default model (role file `model:`) */
  model?: string
  path?: string
  /** BL-051: model chosen in Settings → Sub-agents ("inherit" = follow the main model) */
  pinned?: string
  /** where the role's model comes from: Settings, the role file, or the main session */
  modelSource?: 'settings' | 'role' | 'main'
}
export interface RolesResponse {
  roles: RoleSummary[]
  errors: string[]
  /** BL-051: the file Settings → Sub-agents writes (`agentModels`) */
  settingsFile?: string
  /** BL-054b: `vision.relay` in effect for this workspace (all settings files merged) */
  visionRelay?: string
  /** BL-054b: `vision.relay` saved in the user settings file (what the page edits) */
  userVisionRelay?: string
}
/**
 * BL-282: GET/PUT /api/local-models — speed-ups for models on a local server (Ollama, LM Studio, LAN).
 * `saved` is what ~/.ode/settings.json holds; `effective` has the defaults filled in. maxPixels is
 * `vision.maxPixels` (all models; 0 = images as they are).
 */
export interface LocalModelsResponse {
  saved: { fastVision?: boolean; fastCompaction?: boolean; leanTools?: boolean; contextWindow?: number }
  effective: { fastVision: boolean; fastCompaction: boolean; leanTools: boolean; contextWindow: number }
  maxPixels: number
  /** maxPixels saved in the user file (unset = the default) */
  savedMaxPixels?: number
  defaultMaxPixels: number
  contextChoices: number[]
}
/** PUT /api/local-models — a value of null puts that setting back to its default */
export interface LocalModelsBody {
  fastVision?: boolean | null
  fastCompaction?: boolean | null
  leanTools?: boolean | null
  contextWindow?: number | null
  maxPixels?: number | null
}
/** PUT /api/vision/relay — null clears it (text-only models then get file paths only) */
export interface VisionRelayBody {
  model: string | null
}
/** PUT /api/roles/:name/model — null resets the role to its default */
export interface RoleModelBody {
  model: string | null
}
export interface PluginsResponse {
  installed: PluginSummary[]
  /** with ?cwd=: plugins a new session in that workspace loads, and why others are skipped */
  loaded?: string[]
  skipped?: Array<{ name: string; reason: string }>
}
