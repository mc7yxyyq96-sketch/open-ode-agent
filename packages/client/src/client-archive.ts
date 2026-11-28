// AR-a 自动归档 (desktop and CLI share these). Kept off client.ts (size cap). Nothing here deletes a chat.
import type { AutoArchiveBody, AutoArchivePreview, AutoArchiveResponse } from '@ode/server'
import { RewindClientMethods } from './client-rewind'

export abstract class ArchiveClientMethods extends RewindClientMethods {
  /** the switch (off by default), the days, the last sweep and how many chats are archived */
  autoArchive() {
    return this.req<AutoArchiveResponse>('GET', '/api/auto-archive')
  }
  /** turn on / off or change the days; turning on (or changing the days while on) tidies up at once, as the preview showed */
  setAutoArchive(b: AutoArchiveBody) {
    return this.req<AutoArchiveResponse>('PUT', '/api/auto-archive', b)
  }
  /** what a sweep would archive now (and which idle chats it keeps, and why) — nothing changes */
  autoArchivePreview(days?: number) {
    return this.req<AutoArchivePreview>('GET', `/api/auto-archive/preview${days === undefined ? '' : `?days=${days}`}`)
  }
  /** sweep now (only while on) */
  runAutoArchive() {
    return this.req<AutoArchiveResponse>('POST', '/api/auto-archive/run', {})
  }
  /** put back every chat the last sweep archived */
  undoAutoArchive() {
    return this.req<AutoArchiveResponse>('POST', '/api/auto-archive/undo', {})
  }
  /** bring archived chats back (yours or automatic) */
  restoreArchived(ids: string[]) {
    return this.req<AutoArchiveResponse>('POST', '/api/auto-archive/restore', { ids })
  }
  /** "不要自动归档这个聊天" (false = it may be archived again) */
  keepFromAutoArchive(id: string, keep: boolean) {
    return this.req<{ id: string; keep: boolean }>('PUT', `/api/sessions/${encodeURIComponent(id)}/auto-archive-keep`, { keep })
  }
}
