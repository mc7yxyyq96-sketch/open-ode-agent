// BL-MODE-6: a new chat starts on the provider's coding model, the
// "Coding pick" badge in coding chats, and the code-map part of the coding status line.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { loadLastPick, newChatPick, saveLastPick, LAST_PICK_KEY } from '../src/renderer/src/lib/effort-memory'
import { CODING_PICK, modelPickerItems } from '../src/renderer/src/lib/model-picker'
import { viewFromStatus, viewFromWarm } from '../src/renderer/src/lib/code-map'
import { CodeMapStatus } from '../src/renderer/src/ui/CodeMapStatus'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN as zhCN } from '../src/renderer/src/i18n/zh-CN'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  setLangPref('en')
  localStorage.clear()
  document.body.innerHTML = ''
})

const providers = [
  { id: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat'], defaultModel: 'deepseek-flash', codingModel: 'deepseek-v4-pro', available: true, thinking: ['low', 'high'] },
  { id: 'mock', models: ['scripted', 'vision'], defaultModel: 'scripted', codingModel: 'scripted', available: true, thinking: [] },
]

describe('new chat model pick (BL-MODE-6)', () => {
  it('a fresh device starts on the provider\'s coding model', () => {
    expect(newChatPick(localStorage, providers, 'deepseek')).toEqual({ provider: 'deepseek', model: 'deepseek-v4-pro' })
  })

  it('the saved pick wins while its provider can still run it', () => {
    saveLastPick(localStorage, { provider: 'mock', model: 'vision', thinking: null })
    expect(newChatPick(localStorage, providers, 'deepseek')).toMatchObject({ provider: 'mock', model: 'vision' })
    localStorage.setItem(LAST_PICK_KEY, JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', thinking: 'high' }))
    expect(newChatPick(localStorage, providers, 'deepseek')).toEqual({ provider: 'deepseek', model: 'deepseek-chat', thinking: 'high' })
    expect(loadLastPick(localStorage)).toMatchObject({ model: 'deepseek-chat' })
  })

  it('a saved pick whose provider went away falls back to the coding model; no coding model → default', () => {
    saveLastPick(localStorage, { provider: 'openai', model: 'gpt-5', thinking: null })
    expect(newChatPick(localStorage, providers, 'deepseek')).toEqual({ provider: 'deepseek', model: 'deepseek-v4-pro' })
    const noCoder = [{ ...providers[0]!, codingModel: undefined }]
    localStorage.clear()
    expect(newChatPick(localStorage, noCoder, 'deepseek')).toEqual({ provider: 'deepseek', model: 'deepseek-flash' })
    expect(newChatPick(localStorage, providers, undefined)).toBeUndefined()
  })
})

describe('Coding pick badge (BL-MODE-6)', () => {
  it('marks the coding model in coding chats only, and never hides a server badge', () => {
    const coding = modelPickerItems(providers, 'deepseek|deepseek-flash', { coding: true })
    expect(coding.filter((i) => i.badge === CODING_PICK).map((i) => i.id)).toEqual(['deepseek|deepseek-v4-pro', 'mock|scripted'])
    expect(modelPickerItems(providers, 'deepseek|deepseek-flash').some((i) => i.badge)).toBe(false)
    const withInfo = [{ ...providers[0]!, modelInfo: { 'deepseek-v4-pro': { badge: '限时免费' } } }]
    expect(modelPickerItems(withInfo, undefined, { coding: true }).find((i) => i.id === 'deepseek|deepseek-v4-pro')!.badge).toBe('限时免费')
    expect(zhCN['Coding pick']).toBe('编程推荐')
  })
})

describe('code map status line (BL-MODE-6)', () => {
  it('pure views', () => {
    expect(viewFromWarm({ state: 'started' })).toBe('poll')
    expect(viewFromWarm({ state: 'running' })).toBe('poll')
    expect(viewFromWarm({ state: 'ready', files: 12 })).toEqual({ state: 'ready', files: 12 })
    expect(viewFromWarm({ state: 'off' })).toBeUndefined()
    expect(viewFromWarm({ state: 'skipped' })).toBeUndefined()
    expect(viewFromStatus({ memory: { loaded: false, files: 0 }, warming: true })).toEqual({ state: 'loading' })
    expect(viewFromStatus({ memory: { loaded: true, files: 5 }, warming: false })).toEqual({ state: 'ready', files: 5 })
    expect(viewFromStatus({ memory: { loaded: false, files: 0 }, warming: false })).toBeUndefined()
  })

  it('warms on mount, shows "Mapping code…" then the file count, opens Code index on click (zh)', async () => {
    setLangPref('zh-CN')
    let polls = 0
    const calls: string[] = []
    const client = {
      warmCodeIndex: async (cwd: string) => (calls.push(`warm ${cwd}`), { root: cwd, state: 'started' as const }),
      codeIndex: async (cwd: string) => (calls.push(`status ${cwd}`), ++polls < 2 ? { memory: { loaded: false, files: 0 }, warming: true } : { memory: { loaded: true, files: 1234 }, warming: false }),
    }
    let opened = 0
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    await act(async () => root.render(createElement(CodeMapStatus, { client: client as any, cwd: '/p', onOpen: () => opened++ })))
    expect(el.textContent).toBe('正在建立代码地图…')
    await act(async () => new Promise((r) => setTimeout(r, 900)))
    expect(el.textContent).toBe('代码地图 · 1,234 个文件')
    ;(el.querySelector('[data-testid="code-map-status"]') as HTMLElement).click()
    expect(opened).toBe(1)
    expect(calls).toEqual(['warm /p', 'status /p', 'status /p'])
    await act(async () => root.unmount())
  })

  it('shows nothing when the warm-up is off or skipped (home folder)', async () => {
    const client = { warmCodeIndex: async (cwd: string) => ({ root: cwd, state: 'skipped' as const, reason: 'home' }), codeIndex: async () => ({ memory: { loaded: false, files: 0 } }) }
    const el = document.createElement('div')
    const root = createRoot(el)
    await act(async () => root.render(createElement(CodeMapStatus, { client: client as any, cwd: '/home/u', onOpen: () => {} })))
    expect(el.textContent).toBe('')
    await act(async () => root.unmount())
  })
})
