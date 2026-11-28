// INV-2 「时光倒流」: the App's rewind wiring (dialog, what happens after a rewind, fork from a message, re-reading the chat),
// moved out of App.tsx unchanged so App stays under its size cap.
import type { AgentClient, ChatItem } from '@ode/client'
import type { RewindResponse, SessionDetail } from '@ode/server'
import type { RefObject } from 'react'
import { t } from '../i18n'
import { reloadChatItems } from '../lib/rewind'
import { RewindDialog } from './LazyPages'
import { TimelinePanel } from './Timeline'

export interface AppRewindDeps {
  client?: AgentClient
  detail?: SessionDetail
  cwd?: string
  setOverlay(o: null | { kind: 'rewind'; index: number; step?: string }): void
  /** INV-2f: a turn is running (the timeline's buttons wait) */
  busy?: boolean
  setError(e: string): void
  setDraft(d: string): void
  composer: RefObject<{ focus(): void } | null>
  refreshList(c?: AgentClient): unknown
  loadGit(cwd: string): unknown
  open(c: AgentClient, id: string): Promise<unknown>
  /** INV-2c: put re-read chat items in place (dropped when another chat is open by now) */
  reload(sessionId: string, items: ChatItem[]): unknown
}

export function appRewind(d: AppRewindDeps) {
  const { client, detail, cwd } = d
  const reloadChat = () => client && detail && void reloadChatItems(client, detail.meta.id).then((items) => d.reload(detail.meta.id, items))
  function afterRewind(r: RewindResponse) {
    d.setOverlay(null)
    if (r.failed.length) d.setError(t('Could not restore {paths}: {error}', { paths: r.failed.map((f) => f.path).join(', '), error: r.failed[0]!.error }))
    if (r.chat) reloadChat() // INV-2c: cut mid-turn (a step + conversation): the chat is read again
    else if (r.conversation) {
      // the message comes back into the composer so it can be edited and re-sent
      d.setDraft(r.prompt)
      requestAnimationFrame(() => d.composer.current?.focus())
    }
    if (client) void d.refreshList(client)
    if (r.code && r.restored.length && cwd) void d.loadGit(cwd)
  }

  /** branch into a new session: the history before the user message at `index` (or all of it), then open it */
  async function forkAt(index?: number) {
    if (!client || !detail) return
    try {
      const r = await client.fork(detail.meta.id, index === undefined ? {} : { index })
      await d.refreshList(client)
      await d.open(client, r.session.meta.id)
      d.setDraft(r.prompt)
      requestAnimationFrame(() => d.composer.current?.focus())
    } catch (e: any) {
      d.setError(t('Could not fork: {error}', { error: e?.message ?? e }))
    }
  }


  /** the rewind dialog for `{ kind: 'rewind' }` overlays (INV-2b `step`: a tool call id) */
  const rewindOverlay = (o: { kind: 'rewind'; index: number; step?: string } | { kind: 'timeline' }) =>
    !client || !detail ? null : o.kind === 'timeline' ? (
      // INV-2f: the timeline opens the usual dialogs; an undo / redo from it re-reads the chat when messages moved
      <TimelinePanel client={client} sessionId={detail.meta.id} busy={!!d.busy} onClose={() => d.setOverlay(null)} onRewind={(index, step) => d.setOverlay({ kind: 'rewind', index, ...(step ? { step } : {}) })} onUndone={(r) => (cwd && d.loadGit(cwd), r.chat === 'restored' || r.chat === 'cut' ? reloadChat() : undefined)} />
    ) : client && detail ? <RewindDialog client={client} sessionId={detail.meta.id} index={o.index} step={o.step} cwd={detail.meta.cwd} onClose={() => d.setOverlay(null)} onDone={afterRewind} /> : null

  return { reloadChat, afterRewind, forkAt, rewindOverlay }
}
