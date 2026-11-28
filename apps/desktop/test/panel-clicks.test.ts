// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { closeAutoArchive, } from '../src/renderer/src/lib/auto-archive'
import type { PickerItem } from '../src/renderer/src/lib/model-picker'
import { closePresets, } from '../src/renderer/src/lib/presets'
import { closeRiskPanel, } from '../src/renderer/src/lib/risk'
import { computeNextStick } from '../src/renderer/src/lib/stream-memo'
import { Composer } from '../src/renderer/src/ui/Composer'
import { ContextMenu } from '../src/renderer/src/ui/ContextMenu'
import { GoToFile } from '../src/renderer/src/ui/FilePeek'
import { Menu } from '../src/renderer/src/ui/Menu'
import { ModelPickerList } from '../src/renderer/src/ui/ModelPickerList'
import { Palette, type Command } from '../src/renderer/src/ui/Palette'
import { ComposerPicker, type PickerRow } from '../src/renderer/src/ui/Picker'
import { SessionPlugins } from '../src/renderer/src/ui/SessionPlugins'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const desktopRoot = path.resolve(import.meta.dirname, '..')
const rendererSrc = path.join(desktopRoot, 'src/renderer/src')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  _resetLocale()
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (!window.matchMedia) {
    window.matchMedia = (() => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  closePresets()
  closeRiskPanel()
  closeAutoArchive()
  vi.restoreAllMocks()
})

describe('OS window-drag region & paint-containment safety (styles.css)', () => {
  it('marks all floating panels, menus, popovers, dialogs, and option roles as -webkit-app-region: no-drag', () => {
    const css = fs.readFileSync(path.join(rendererSrc, 'styles.css'), 'utf8')
    for (const sel of [
      '.overlay',
      '.palette',
      '.sheet',
      '.menu',
      '.pop',
      '.ym-pop',
      '.cpick',
      '.ctx-card',
      '.inbox',
      '.plugpick',
      '.sched-tellme-menu',
      '.bp-suggest',
      "[role='dialog']",
      "[role='listbox']",
      "[role='menu']",
      "[role='option']",
      "[role='menuitem']",
      "[role='menuitemcheckbox']",
      "[role='menuitemradio']",
    ]) {
      expect(css).toContain(sel)
    }
    expect(css).toMatch(/\.topbar\s+:is\([^)]*\.menu-wrap[^)]*\.menu[^)]*\.plugpick[^)]*\)/)
    expect(css).toMatch(/\.sp-head\s+:is\([^)]*\.menu-wrap[^)]*\.menu[^)]*\)/)
  })

  it('avoids thread content-visibility placeholders and preserves bottom stickiness across downward content growth (#108)', () => {
    const css = fs.readFileSync(path.join(rendererSrc, 'styles.css'), 'utf8')
    expect(css).not.toMatch(/\.thread\s*>[^{]*\{\s*content-visibility:\s*auto/)
    expect(css).not.toContain('contain-intrinsic-size: auto 76px')

    // Within 80px of bottom -> always attaches
    expect(computeNextStick({ wasStick: false, scrollTop: 9150, peakScrollTop: 0, scrollHeight: 10000, clientHeight: 800 })).toBe(true)
    // Content grew downward (+600px) while scrollTop stayed at peak 9200 -> stays attached (never falsely detaches!)
    expect(computeNextStick({ wasStick: true, scrollTop: 9200, peakScrollTop: 9200, scrollHeight: 10600, clientHeight: 800 })).toBe(true)
    // User scrolled upward (9200 -> 9050, >= 80px from bottom) -> cleanly detaches!
    expect(computeNextStick({ wasStick: true, scrollTop: 9050, peakScrollTop: 9200, scrollHeight: 10000, clientHeight: 800 })).toBe(false)
    // Already detached and still far from bottom -> stays detached even when scrolling down slightly
    expect(computeNextStick({ wasStick: false, scrollTop: 5200, peakScrollTop: 9200, scrollHeight: 10000, clientHeight: 800 })).toBe(false)
  })
})

describe('ComposerPicker mouse click & focus retention', () => {
  it('prevents mousedown focus loss across .cpick header/list/items and picks via click without hover scroll thrash', () => {
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const picked: Array<[number, string]> = []
    const rows: PickerRow[] = [
      { kind: 'command', r: { item: { name: 'model', description: 'Switch model', kind: 'builtin' }, score: 10, hits: [] } },
      { kind: 'command', r: { item: { name: 'clear', description: 'Clear chat', kind: 'builtin' }, score: 9, hits: [] } },
    ]

    function Harness() {
      const [active, setActive] = useState(0)
      return createElement(ComposerPicker, {
        title: 'Commands',
        rows,
        active,
        setActive,
        onPick: (i, how) => picked.push([i, how]),
        empty: 'None',
      })
    }

    act(() => root.render(createElement(Harness)))
    scrollSpy.mockClear()

    // Clicking .cpick-head cancels mousedown so textarea never blurs
    const head = host.querySelector('.cpick-head')!
    const headDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => {
      head.dispatchEvent(headDown)
    })
    expect(headDown.defaultPrevented).toBe(true)

    // Pointer hover highlights row 1 WITHOUT scrolling the list under the pointer
    const items = host.querySelectorAll<HTMLElement>('.cpick-item')
    act(() => {
      items[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    expect(items[1]!.classList.contains('active')).toBe(true)
    expect(scrollSpy).not.toHaveBeenCalled()

    // Clicking row 1 cancels mousedown and invokes onPick(1, 'click')
    const itemDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => {
      items[1]!.dispatchEvent(itemDown)
      items[1]!.click()
    })
    expect(itemDown.defaultPrevented).toBe(true)
    expect(picked).toEqual([[1, 'click']])
  })

  it('keeps slash picker open in Composer when clicking .cpick header or items', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const drafts: string[] = []
    function ComposerHarness() {
      const [draft, setDraft] = useState('')
      return createElement(Composer, {
        draft,
        setDraft: (next: string) => {
          drafts.push(next)
          setDraft(next)
        },
        onSend: vi.fn(),
        onStop: vi.fn(),
        commands: [{ name: 'compact', description: 'Compact chat', kind: 'builtin' }],
        busy: false,
        disabled: false,
        providers: [],
        modes: [],
        setMode: vi.fn(),
        setModel: vi.fn(),
        setThinking: vi.fn(),
      })
    }
    act(() => root.render(createElement(ComposerHarness)))

    const ta = host.querySelector('textarea')!
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      ta.focus()
      valueSetter.call(ta, '/')
      ta.setSelectionRange(1, 1)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const picker = host.querySelector('.cpick')
    expect(picker).not.toBeNull()

    // Simulate a blur whose relatedTarget is inside .cpick — picker must stay mounted
    act(() => {
      ta.dispatchEvent(new FocusEvent('blur', { bubbles: true, relatedTarget: picker }))
    })
    expect(host.querySelector('.cpick')).not.toBeNull()

    // Click the command item
    const item = host.querySelector<HTMLElement>('.cpick-item')!
    act(() => {
      item.click()
    })
    expect(drafts.at(-1)).not.toBe('/')
  })
})

describe('Keyboard vs pointer scroll stability across Menu, Palette, GoToFile, ModelPickerList, ContextMenu & SessionPlugins', () => {
  it('Menu: pointermove highlights without scrollIntoView; ArrowDown scrolls; click selects', () => {
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const selected: string[] = []
    act(() =>
      root.render(
        createElement(Menu, {
          label: 'More panels',
          items: [
            { id: 'git', label: 'Source control' },
            { id: 'search', label: 'Search in files' },
          ],
          onSelect: (id) => selected.push(id),
          trigger: (p) => createElement('button', { ref: p.ref, onClick: p.toggle, 'data-testid': 'trig' }, 'Open'),
        }),
      ),
    )

    act(() => host.querySelector<HTMLElement>('[data-testid="trig"]')!.click())
    scrollSpy.mockClear()

    const opts = host.querySelectorAll<HTMLElement>('.menu-item')
    act(() => {
      opts[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    expect(opts[1]!.classList.contains('active')).toBe(true)
    expect(scrollSpy).not.toHaveBeenCalled()

    act(() => {
      host.querySelector('.menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(scrollSpy).toHaveBeenCalledTimes(1)

    act(() => opts[1]!.click())
    expect(selected).toEqual(['search'])
  })

  it('Palette & GoToFile: pointermove highlights without scrollIntoView; click executes', () => {
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const ran: string[] = []
    const cmds: Command[] = [
      { id: 'a', label: 'Alpha', group: 'Actions', run: () => ran.push('a') },
      { id: 'b', label: 'Beta', group: 'Actions', run: () => ran.push('b') },
    ]
    act(() => root.render(createElement(Palette, { commands: cmds, onClose: vi.fn() })))
    scrollSpy.mockClear()

    const palItems = host.querySelectorAll<HTMLElement>('.pal-item')
    act(() => {
      palItems[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    expect(scrollSpy).not.toHaveBeenCalled()
    act(() => palItems[1]!.click())
    expect(ran).toEqual(['b'])

    const pickedFiles: string[] = []
    act(() =>
      root.render(
        createElement(GoToFile, {
          files: ['src/one.ts', 'src/two.ts'],
          recent: [],
          onPick: (r) => pickedFiles.push(r.path),
          onClose: vi.fn(),
        }),
      ),
    )
    scrollSpy.mockClear()
    const gotoItems = host.querySelectorAll<HTMLElement>('.pal-item')
    act(() => {
      gotoItems[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    expect(scrollSpy).not.toHaveBeenCalled()
    act(() => gotoItems[1]!.click())
    expect(pickedFiles).toEqual(['src/two.ts'])
  })

  it('ModelPickerList, ContextMenu & SessionPlugins: pointermove + click select cleanly without scroll thrash', () => {
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const pickedModel: string[] = []
    const items: PickerItem[] = [
      { id: 'openai|gpt-5', label: 'gpt-5', name: 'GPT-5', section: 'OpenAI', checked: true, disabled: false },
      { id: 'anthropic|claude-4', label: 'claude-4', name: 'Claude 4', section: 'Anthropic', checked: false, disabled: false },
    ]
    act(() =>
      root.render(
        createElement(ModelPickerList, {
          id: 'mp',
          items,
          recent: [],
          canGoBack: false,
          onBack: vi.fn(),
          onClose: vi.fn(),
          onPick: (it) => pickedModel.push(it.id),
          onManage: vi.fn(),
        }),
      ),
    )
    scrollSpy.mockClear()
    const rows = host.querySelectorAll<HTMLElement>('.ym-row')
    act(() => {
      rows[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    expect(scrollSpy).not.toHaveBeenCalled()
    act(() => rows[1]!.click())
    expect(pickedModel).toEqual(['anthropic|claude-4'])

    const ctxPicked: string[] = []
    act(() =>
      root.render(
        createElement(ContextMenu, {
          x: 20,
          y: 20,
          label: 'Actions',
          items: [
            { id: 'copy', label: 'Copy' },
            { id: 'delete', label: 'Delete' },
          ],
          onSelect: (id) => ctxPicked.push(id),
          onClose: vi.fn(),
        }),
      ),
    )
    act(() => host.querySelectorAll<HTMLElement>('.ctx-menu .menu-item')[1]!.click())
    expect(ctxPicked).toEqual(['delete'])

    const plugChanges: unknown[] = []
    act(() =>
      root.render(
        createElement(SessionPlugins, {
          rows: [{ name: 'demo', version: '1.0.0', available: true, on: true, facts: '1 skill' }],
          pick: null,
          busy: false,
          isDefault: true,
          onChange: (p) => plugChanges.push(p),
          onDefault: vi.fn(),
          onManage: vi.fn(),
        }),
      ),
    )
    act(() => host.querySelector<HTMLElement>('.plugin-chip')!.click())
    act(() => host.querySelector<HTMLElement>('.plugpick-row')!.click())
    expect(plugChanges).toEqual([[]])
  })
})


describe('Composer input box height & signature Memory controls (#84)', () => {
  it('never collapses .composer textarea to 0px when mounted hidden (scrollHeight === 0) and resets scrollTop on empty draft', () => {
    const css = fs.readFileSync(path.join(rendererSrc, 'styles.css'), 'utf8')
    expect(css).toMatch(/\.composer textarea\s*\{[\s\S]*?min-height:\s*42px;/)

    const dock = document.createElement('div')
    dock.hidden = true
    host.appendChild(dock)
    const dockRoot = createRoot(dock)
    try {
      act(() =>
        dockRoot.render(
          createElement(Composer, {
            draft: '',
            setDraft: vi.fn(),
            onSend: vi.fn(),
            onStop: vi.fn(),
            busy: false,
            disabled: true,
            assistant: true,
            providers: [],
            modes: ['default'],
            setMode: vi.fn(),
            setModel: vi.fn(),
            setThinking: vi.fn(),
          }),
        ),
      )
      const ta = dock.querySelector('textarea')!
      // Even while dock is hidden (jsdom scrollHeight === 0), height must be >= 42px, never 0px!
      expect(parseFloat(ta.style.height)).toBeGreaterThanOrEqual(42)
      expect(ta.style.overflowY).toBe('hidden')

      // Un-hide dock and enable composer (simulating clicking an Assistant chat from AssistantHome)
      dock.hidden = false
      ta.scrollTop = 64
      act(() =>
        dockRoot.render(
          createElement(Composer, {
            draft: '',
            setDraft: vi.fn(),
            onSend: vi.fn(),
            onStop: vi.fn(),
            busy: false,
            disabled: false,
            assistant: true,
            providers: [],
            modes: ['default'],
            setMode: vi.fn(),
            setModel: vi.fn(),
            setThinking: vi.fn(),
          }),
        ),
      )
      expect(parseFloat(ta.style.height)).toBeGreaterThanOrEqual(42)
      expect(ta.scrollTop).toBe(0)
    } finally {
      act(() => dockRoot.unmount())
      dock.remove()
    }
  })

  it('exposes signature Memory & no-remember controls on Composer bar and Sidebar footer', () => {
    const onMemory = vi.fn()
    const onToggleNoRemember = vi.fn()
    act(() =>
      root.render(
        createElement(Composer, {
          draft: '',
          setDraft: vi.fn(),
          onSend: vi.fn(),
          onStop: vi.fn(),
          busy: false,
          disabled: false,
          assistant: true,
          memory: { on: true, label: '3 memories', title: 'Click to review' },
          onMemory,
          noRemember: { armed: false, onToggle: onToggleNoRemember },
          providers: [],
          modes: ['default'],
          setMode: vi.fn(),
          setModel: vi.fn(),
          setThinking: vi.fn(),
        }),
      ),
    )
    const memBtn = host.querySelector<HTMLButtonElement>('[data-testid="composer-memory"]')
    const nrBtn = host.querySelector<HTMLButtonElement>('[data-testid="no-remember-toggle"]')
    expect(memBtn).not.toBeNull()
    expect(memBtn!.textContent).toContain('3 memories')
    expect(nrBtn).not.toBeNull()
    act(() => {
      memBtn!.click()
      nrBtn!.click()
    })
    expect(onMemory).toHaveBeenCalledTimes(1)
    expect(onToggleNoRemember).toHaveBeenCalledTimes(1)


    const appSrc = fs.readFileSync(path.join(rendererSrc, 'App.tsx'), 'utf8')
    expect(appSrc).toContain("testid: 'side-memory'")
  })
})
