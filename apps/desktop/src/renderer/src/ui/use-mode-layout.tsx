import { Columns2, PanelRightClose } from 'lucide-react'
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'
import {
  codingPanelFor,
  loadModeLayout,
  modeLayoutClass,
  saveModeLayout,
  withCodingLayout,
  withCodingPanel,
  type CodingLayout,
  type ModeLayoutPrefs,
} from '../lib/mode-layout'
import type { Command } from './Palette'
import type { PanelId } from './Panels'

interface Deps {
  /** an open chat (not the home screen) */
  inChat: boolean
  panel: PanelId | null
  setPanel: Dispatch<SetStateAction<PanelId | null>>
  hasGit: boolean
}

/**
 * side-by-side workbench or a focused chat.
 * Layout controls feed the composer "+" menu. Lives outside App.tsx.
 */
export type ModeLayoutCtrl = {
  coding: CodingLayout
  setCoding(layout: CodingLayout): void
}

export function useModeLayout(d: Deps): {
  className: string
  layout: ModeLayoutCtrl
  commands: Command[]
  prefs: ModeLayoutPrefs
  setCoding(layout: CodingLayout): void
} {
  const [prefs, setPrefsRaw] = useState<ModeLayoutPrefs>(() => loadModeLayout())
  const setPrefs = useCallback((next: ModeLayoutPrefs) => {
    setPrefsRaw(next)
    saveModeLayout(next)
  }, [])
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  // skip the "user closed panel → chat" sync right after we open a workbench panel ourselves
  const skipClose = useRef(false)

  const setCoding = useCallback(
    (layout: CodingLayout) => {
      const cur = prefsRef.current
      const next = withCodingLayout(cur, layout, d.panel)
      setPrefs(next)
      if (layout === 'workbench') {
        const want = codingPanelFor(next, d.hasGit)
        if (want) {
          skipClose.current = true
          d.setPanel(want)
        }
      } else d.setPanel(null)
    },
    [d, setPrefs],
  )

  // Workbench: open the remembered / default side panel when entering a project chat
  // (git status loads async — upgrade plan → git once the repo probe returns)
  useEffect(() => {
    if (!d.inChat) return
    if (prefs.coding !== 'workbench') return
    const want = codingPanelFor(prefs, d.hasGit)
    if (!want) return
    if (!d.panel || (d.panel === 'plan' && want === 'git')) {
      skipClose.current = true
      d.setPanel(want)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once per layout / chat entry; panel itself is the output
  }, [d.inChat, prefs.coding, prefs.codingPanel, d.hasGit])

  // Keep prefs in sync with the open panel (and flip to chat-focused when the user closes it)
  useEffect(() => {
    // An event-driven preview must never opt the user into an IDE layout.
    if (!d.inChat || d.panel === 'canvas') return
    const cur = prefsRef.current
    if (d.panel) {
      if (skipClose.current) skipClose.current = false
      if (cur.codingPanel !== d.panel || cur.coding !== 'workbench') setPrefs(withCodingPanel(cur, d.panel))
      return
    }
    if (skipClose.current) {
      skipClose.current = false
      return
    }
    if (cur.coding === 'workbench') setPrefs(withCodingLayout(cur, 'chat', cur.codingPanel))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.panel, d.inChat])

  const className = modeLayoutClass(prefs, !!d.panel)
  const layout: ModeLayoutCtrl = { coding: prefs.coding, setCoding }

  const kw = 'layout workbench side panel 布局 并排 侧栏'
  const commands: Command[] = [
    {
      id: 'layout.workbench',
      group: 'Settings',
      label: 'Layout: Side by side',
      hint: 'chat + files / git',
      keywords: kw,
      icon: <Columns2 size={15} />,
      run: () => setCoding('workbench'),
    },
    {
      id: 'layout.chat',
      group: 'Settings',
      label: 'Layout: Chat focused',
      hint: 'hide the side panel by default',
      keywords: kw,
      icon: <PanelRightClose size={15} />,
      run: () => setCoding('chat'),
    },
  ]

  return { className, layout, commands, prefs, setCoding }
}
