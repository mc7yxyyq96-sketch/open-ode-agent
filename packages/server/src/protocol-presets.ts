// PS-a 预设: wire types (protocol.ts is at its cap). A preset never carries a dangerous switch (see core chat-presets.ts).
import type { ChatPreset, ChatSettingsNow, DroppedKey, PresetBlocked, PresetCeiling, PresetChange, PresetToolGroup, SessionPreset } from '@ode/core'

export type { ChatPreset, ChatSettingsNow, DroppedKey, PresetBlocked, PresetCeiling, PresetChange, PresetToolGroup, SessionPreset }

/** GET /api/presets?cwd= */
export interface PresetsResponse {
  presets: ChatPreset[]
  /** the project's cap for every preset (from <project>/.ode/presets.json) */
  ceiling?: PresetCeiling
  groups: Array<{ id: PresetToolGroup; label: string }>
  /** files that could not be read, presets that could not be used */
  errors: string[]
  /** keys left out of the files (dangerous switches, unknown keys) */
  dropped: Array<DroppedKey & { preset?: string; where: 'user' | 'project' }>
  limits: { name: number; description: number; instructions: number; presets: number }
}

/** POST /api/presets: a preset written by hand, or `fromSession` = 「存为预设」 from that chat's settings now */
export interface SavePresetBody {
  name: string
  description?: string
  fromSession?: string
  model?: string
  mode?: string
  thinking?: string
  instructions?: string
  toolsOff?: string[]
}

export interface SavePresetResponse {
  ok: true
  preset: ChatPreset
  replaced: boolean
  /** what was not saved, and why (Full access, Auto-review, …) */
  dropped: DroppedKey[]
}

/** GET /api/sessions/:id/preset */
export interface SessionPresetResponse {
  now: ChatSettingsNow
  preset?: SessionPreset
}

/** POST /api/sessions/:id/preset/preview and the 409 of an apply whose plan went stale */
export interface PresetPreviewResponse {
  preset: { id: string; name: string; source: ChatPreset['source'] }
  now: ChatSettingsNow
  next: ChatSettingsNow
  changes: PresetChange[]
  blocked: PresetBlocked[]
  /** send this back to apply exactly this plan */
  key: string
  /** a chat with no messages yet: the apps may switch at once (the diff is still shown) */
  fresh: boolean
}

/** POST /api/sessions/:id/preset — `key` from the preview (a chat with no messages may leave it out) */
export interface ApplyPresetBody {
  preset: string
  key?: string
}

export interface ApplyPresetResponse {
  ok: true
  preset: SessionPreset
  changes: PresetChange[]
  blocked: PresetBlocked[]
  now: ChatSettingsNow
}
