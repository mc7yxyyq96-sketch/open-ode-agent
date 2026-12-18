// @vitest-environment jsdom
import type { AgentClient } from '@ode/client'
import type { WorkBackgroundItem } from '@ode/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { WorkBackground } from '../src/renderer/src/ui/WorkBackground'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const onOpen = vi.fn(), workBackground = vi.fn(), controlTurn = vi.fn()
const client = { workBackground, controlTurn } as unknown as AgentClient
const row: WorkBackgroundItem = {
  sessionId: 'another', title: '检查表格', status: 'running', control: { id: 'first', state: 'running' },
  queued: 1, jobs: 0, helpers: 2,
}
const render = (sid = 'current') => act(async () => { root.render(createElement(WorkBackground, { sid, client, onOpen })) })
const button = (s: string) => host.querySelector<HTMLButtonElement>('.work-bg-' + s)!
const click = (s: string) => act(async () => { button(s).click() })

beforeEach(() => {
  setLangPref('zh-CN')
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  workBackground.mockResolvedValue({ items: [row] })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
})

describe('background activity inside the project hub', () => {
  it('controls the selected chat and exact turn, requiring a second press to stop', async () => {
    await render()
    expect(host.textContent).toContain('2 个助手 · 1 条待发送')
    workBackground.mockResolvedValueOnce({ items: [{ ...row, status: 'paused', control: { id: 'first', state: 'paused' } }] })
    await click('pause')
    expect(controlTurn).toHaveBeenCalledWith('another', 'first', 'pause')
    expect(button('pause').textContent).toBe('继续')
    await click('pause')
    expect(controlTurn).toHaveBeenCalledWith('another', 'first', 'resume')
    await click('stop')
    expect(controlTurn).toHaveBeenCalledTimes(2)
    workBackground.mockResolvedValue({ items: [] })
    await click('stop')
    expect(controlTurn).toHaveBeenCalledWith('another', 'first', 'stop')
    expect(host.textContent).toContain('没有后台任务')
  })

  it('routes approval back to the original conversation without answering it', async () => {
    workBackground.mockResolvedValue({ items: [{ ...row, status: 'waiting', attention: 'approval' }] })
    await render()
    expect(host.textContent).toContain('待授权')
    expect(button('pause')).toBeNull()
    await click('open')
    expect(onOpen).toHaveBeenCalledWith('another')
    expect(controlTurn).not.toHaveBeenCalled()
  })

  it('drops late replies when switching projects, and drops stop confirmation on a new run', async () => {
    let complete!: (data: unknown) => void
    workBackground.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    await render('old')
    await render('new')
    expect(workBackground.mock.calls[0][1].aborted).toBe(true)
    await act(async () => complete({ items: [] }))
    await click('stop')
    expect(button('stop').textContent).toContain('确认')
    workBackground.mockResolvedValue({ items: [{ ...row, control: { id: 'second', state: 'running' } }] })
    await act(async () => { host.querySelector<HTMLButtonElement>('.work-bg-caption button')!.click() })
    expect(button('stop').textContent).toBe('停止')
    expect(controlTurn).not.toHaveBeenCalled()
  })
})
