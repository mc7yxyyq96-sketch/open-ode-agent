/**
 * INV-2d: the agent shell in rewinds. The state just before a message (or a step) is the `before` of the first
 * state-only command recorded from there on; a code rewind (message or step) puts the folder and the non-secret
 * variables back (secret values only while still in memory, `lost` otherwise), and the restore point keeps the state
 * it replaced so undo / redo bring it back the same way.
 */
import { restoreShell, shellOf, shellSecrets, type ShellChange, type ShellSnapshot } from './agent-shell'
import type { CheckpointStore } from './checkpoints'
import type { SessionStore } from './store'

/** the shell state just before message `index` (and, with `position`, just before that step of it); undefined = unchanged since */
export function shellTarget(cps: CheckpointStore, sessionId: string, index: number, position?: number): ShellSnapshot | undefined {
  for (const cp of cps.list(sessionId).filter((c) => c.index >= index && c.index >= 0).sort((a, b) => a.index - b.index))
    for (const a of cp.actions) {
      if (!a.shell) continue
      if (position !== undefined && cp.index === index && a.seq !== undefined && a.seq <= position) continue
      return a.shell.before
    }
  return undefined
}

/** what going back to `target` would change in the agent shell now */
export function planShell(store: SessionStore, sessionId: string, target: ShellSnapshot | undefined): ShellChange | undefined {
  const s = store.get(sessionId)
  return target && s ? restoreShell(shellOf(store, sessionId), target, s.meta.cwd, shellSecrets(sessionId)).change : undefined
}

/** put the agent shell back to `target`; `saved` = the state it replaced (for the restore point), when anything changed */
export function rewindShell(store: SessionStore, sessionId: string, target: ShellSnapshot | undefined): { change?: ShellChange; saved?: ShellSnapshot } {
  const s = store.get(sessionId)
  if (!target || !s) return {}
  const cur = shellOf(store, sessionId)
  const { next, change } = restoreShell(cur, target, s.meta.cwd, shellSecrets(sessionId))
  if (!change) return {}
  store.updateMeta(sessionId, { shell: next })
  return { change, saved: cur }
}

/** one line for the model's rewind note */
export function shellNote(c: ShellChange): string {
  const parts: string[] = []
  if (c.cwd) parts.push(`its working directory is ${c.cwd.to || '.'} again (was ${c.cwd.from || '.'})`)
  const vars = c.env.filter((e) => !e.lost).map((e) => e.name)
  if (vars.length) parts.push(`these variables are back as they were: ${vars.join(', ')}`)
  const lost = c.env.filter((e) => e.lost).map((e) => e.name)
  if (lost.length) parts.push(`these secret variables could not be put back (set them again if needed): ${lost.join(', ')}`)
  return `The agent shell was rewound too: ${parts.join('; ')}.`
}
