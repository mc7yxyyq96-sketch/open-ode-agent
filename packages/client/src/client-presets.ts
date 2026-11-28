// PS-a 预设 (desktop and tests share these). Kept off client.ts (size cap).
import type { ApplyPresetBody, ApplyPresetResponse, PresetPreviewResponse, PresetsResponse, SavePresetBody, SavePresetResponse, SessionPresetResponse } from '@ode/server'
import { AutoReviewClientMethods } from './client-auto-review'

export abstract class PresetClientMethods extends AutoReviewClientMethods {
  /** built-ins, yours and the project's (only tighter), for a folder or for a chat's folder */
  presets(o: { cwd?: string; session?: string } = {}) {
    const q = o.session ? `?session=${encodeURIComponent(o.session)}` : o.cwd ? `?cwd=${encodeURIComponent(o.cwd)}` : ''
    return this.req<PresetsResponse>('GET', `/api/presets${q}`)
  }
  /** save one of your presets; `fromSession` = 「存为预设」 from that chat (Full access / Auto-review are never saved) */
  savePreset(b: SavePresetBody) {
    return this.req<SavePresetResponse>('POST', '/api/presets', b)
  }
  deletePreset(name: string) {
    return this.req<{ ok: true }>('DELETE', `/api/presets/${encodeURIComponent(name)}`)
  }
  /** the chat's settings now and its preset */
  sessionPreset(id: string) {
    return this.req<SessionPresetResponse>('GET', `/api/sessions/${encodeURIComponent(id)}/preset`)
  }
  /** what switching to `preset` would change (nothing changes) */
  previewPreset(id: string, preset: string) {
    return this.req<PresetPreviewResponse>('POST', `/api/sessions/${encodeURIComponent(id)}/preset/preview`, { preset })
  }
  /** switch to the plan the preview showed (`key`); a 409 `stale` carries a fresh preview */
  applyPreset(id: string, b: ApplyPresetBody) {
    return this.req<ApplyPresetResponse>('POST', `/api/sessions/${encodeURIComponent(id)}/preset`, b)
  }
  /** 不用预设: drop the preset's instructions and tool limits (mode / model / effort stay) */
  clearPreset(id: string) {
    return this.req<{ ok: true; now: SessionPresetResponse['now'] }>('DELETE', `/api/sessions/${encodeURIComponent(id)}/preset`)
  }
}
