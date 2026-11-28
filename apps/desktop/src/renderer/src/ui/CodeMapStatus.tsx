// BL-MODE-6: "Code map" in the coding status line. Opening a project in a coding chat starts loading its code index
// in the background (server-side, parse workers); this shows "Mapping code…" and then "Code map · N files".
// Clicking it opens Settings → Code index.
import { useEffect, useState } from 'react'
import type { AgentClient } from '@ode/client'
import { viewFromStatus, viewFromWarm, type CodeMapView } from '../lib/code-map'
import { t } from '../i18n'

export function CodeMapStatus({ client, cwd, onOpen }: { client: AgentClient | undefined; cwd: string; onOpen(): void }) {
  const [view, setView] = useState<CodeMapView | undefined>()
  useEffect(() => {
    if (!client) return
    let stop = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setView(undefined)
    const poll = async () => {
      const s = await client.codeIndex(cwd).catch(() => undefined)
      if (stop) return
      const v = s && viewFromStatus(s)
      setView(v)
      if (v?.state === 'loading') timer = setTimeout(() => void poll(), 800)
    }
    void client.warmCodeIndex(cwd).then(
      (w) => {
        if (stop) return
        const v = viewFromWarm(w)
        if (v === 'poll') return (setView({ state: 'loading' }), void poll())
        setView(v)
      },
      () => {},
    )
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [client, cwd])
  if (!view) return null
  const text = view.state === 'loading' ? t('Mapping code…') : t('Code map · {n} files', { n: view.files.toLocaleString() })
  return (
    <span
      className={`code-map ${view.state}`}
      role="button"
      tabIndex={0}
      data-testid="code-map-status"
      title={t('The code map is loaded when a project opens, so the first look at the code is fast. Click for details.')}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
    >
      {text}
    </span>
  )
}
