import type { AgentClient } from '@ode/client'
import { History } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { t } from '../i18n'

/** INV-2b 「时光倒流」: which edit cards can rewind the code to just before their tool call, and how to open the dialog */
type StepRewind = { has(id: string): boolean; open(id: string): void; busy: boolean }
export const StepRewindCtx = createContext<StepRewind | null>(null)

/**
 * Loads the chat's rewindable steps (tool call id → message index) whenever `refreshKey` changes while idle
 * (a turn ended, a rewind or an undo happened); keeps the last list while a turn runs.
 */
export function StepRewindProvider(props: { client?: AgentClient; sessionId?: string; refreshKey: string; busy: boolean; onOpen(index: number, step: string): void; children: ReactNode }) {
  const { client, sessionId, refreshKey, busy, onOpen, children } = props
  const [steps, setSteps] = useState<Map<string, number>>(new Map())
  useEffect(() => {
    if (!client || !sessionId || busy) return
    let live = true
    client.rewindSteps(sessionId).then(
      (r) => live && setSteps(new Map(r.steps.map((s) => [s.toolCallId, s.index]))),
      () => live && setSteps(new Map()),
    )
    return () => {
      live = false
    }
  }, [client, sessionId, refreshKey, busy])
  const value = useMemo<StepRewind>(() => ({ has: (id) => steps.has(id), open: (id) => steps.has(id) && onOpen(steps.get(id)!, id), busy }), [steps, onOpen, busy])
  return <StepRewindCtx.Provider value={value}>{children}</StepRewindCtx.Provider>
}

/** the small 「回到这一步之前」 button in an edit card's header (nothing when the step can't be rewound) */
export function StepRewindButton({ id }: { id: string }) {
  const ctx = useContext(StepRewindCtx)
  if (!ctx?.has(id)) return null
  return (
    <button
      className="icon-btn sm step-rewind-btn"
      data-step-rewind={id}
      disabled={ctx.busy}
      onClick={(e) => (e.stopPropagation(), ctx.open(id))}
      aria-label={t('Rewind code to before this step')}
      title={ctx.busy ? t('Stop the running turn first') : t('Put the files back the way they were just before this edit (and undo the edits after it). The conversation stays.')}
    >
      <History size={13} />
    </button>
  )
}
