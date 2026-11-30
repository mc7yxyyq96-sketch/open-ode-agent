// wire types for /refine and the local masking model proxy

export interface RefineBody {
  /** what the user typed after /refine (the focus of the review) */
  note?: string
}

export interface RefineItem {
  id: string
  kind: 'rule' | 'skill' | 'role' | 'tool-note'
  title: string
  text: string
  target?: string
  status: 'candidate' | 'active' | 'retired'
  runs: number
  ready: boolean
  /** a new candidate (false = one more run for an existing lesson) */
  created: boolean
  /** this chat had already vouched for it */
  repeat: boolean
}

export interface RefineResponse {
  model: string
  items: RefineItem[]
  dropped: Array<{ title: string; reason: 'masked' | 'secret' | 'invalid' | 'deleted' | 'over-limit'; message: string }>
}

export interface RefineSettingsResponse {
  enabled: boolean
  /** hint after a compaction that /refine exists (default off) */
  autoSuggest: boolean
  /** the administrator locked the hint off */
  autoSuggestLocked: boolean
}

export interface ProxyResponse {
  enabled: boolean
  port: number
  restorePlaceholders: boolean
  anthropic: boolean
  /** the enterprise policy allows the proxy */
  allowed: boolean
  /** `proxy.allowed` is set by the administrator */
  locked: boolean
  running: boolean
  /** base URL for OpenAI-compatible clients (while running) */
  url?: string
  /** the random token for this run (while running); never stored */
  token?: string
  error?: string
}

export interface ProxyPutBody {
  enabled?: boolean
  port?: number
  restorePlaceholders?: boolean
  anthropic?: boolean
}
