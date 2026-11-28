// SA-03: Usage → Long tasks card (desktop) — picks, switches and their Chinese words
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { longTaskChoiceLabel } from '../src/renderer/src/lib/long-tasks'
import { LongTasksCard } from '../src/renderer/src/ui/LongTasksCard'

afterEach(() => setLangPref('en'))

describe('SA-03 Long tasks card', () => {
  it('labels the choices, also in Chinese', () => {
    expect([0, 5_000, 30_000, 60_000, 120_000].map(longTaskChoiceLabel)).toEqual(['Off (stop at the timeout)', '5 s', '30 s', '1 min', '2 min'])
    setLangPref('zh-CN')
    expect([0, 10_000, 60_000].map(longTaskChoiceLabel)).toEqual(['关闭（到时间就停掉）', '10 秒', '1 分钟'])
  })

  it('renders the loading state with a Chinese title', () => {
    setLangPref('zh-CN')
    const client = { longTasks: () => new Promise(() => {}), setLongTasks: async () => ({}) } as any
    const html = renderToStaticMarkup(createElement(LongTasksCard, { client }))
    expect(html).toContain('长任务')
    expect(html).toContain('data-testid="long-tasks-card"')
  })
})
