import { expect, it } from 'vitest'
import type { ToolItem } from '@ode/client'
import { recallEntries, recallMatches } from '../src/renderer/src/lib/fold-recall'

const call: ToolItem = { id: 'a', name: 'Read', input: {}, kind: 'tool', output: '印刷厂 · F[3] · 2.40 米', status: 'done' }
const find = (calls: ToolItem[], term: string) => recallMatches(recallEntries(calls), term)

it('matches literal values and original call numbers beyond the 40 recent steps', () => {
  const calls = [call, ...Array.from({ length: 54 }, (_, i) => ({ ...call, id: String(i), output: 'other' }))]
  expect(find(calls, 'f[3]')[0]?.number).toBe(1)
  expect(find(calls, '#01')[0]?.snippet).toContain('印刷厂')
  expect(find(calls, '#55')[0]?.call.id).toBe('53')
  expect(find(calls, '2.40')).toHaveLength(1)
  expect(find(calls, '.*')).toEqual([])
  expect(find(calls, '    ')).toEqual([])
})
it('never reveals restricted, pending, error or shell results via match count or step number', () => {
  const calls: ToolItem[] = [
    { ...call, status: 'running' }, { ...call, status: 'denied' }, { ...call, isError: true },
    { ...call, status: 'awaiting' }, { ...call, name: 'Bash' },
    { ...call, permission: { sensitive: true } as ToolItem['permission'] },
  ]
  expect(find(calls, '印刷厂')).toEqual([])
  expect(find(calls, '#6')).toEqual([])
  expect(find([...calls, call], '印刷厂')[0]?.number).toBe(7)
})
it('searches the displayed calculation and page without indexing internal fields, secrets or paths', () => {
  const url = 'https://example.com/ok'
  const calculation = { path: url, rows: 1, columns: ['承运商', '费用'], values: [['云川', 320]], summary: '总价' }
  const calls = [{ ...call, name: 'BrowserOpen', output: JSON.stringify({
    url, lines: ['现货'], calculation, pageId: 'id-hidden', links: ['url-hidden'],
  }) }, { ...call, input: { file_path: 'private-hidden' }, output: 'API_KEY=sk-abcdef123456abcdef123456abcdef123456' }]
  expect(find(calls, '云川')[0]?.snippet).toContain('320')
  expect(find(calls, '现货')).toHaveLength(1)
  expect(find(calls, 'hidden')).toEqual([])
  expect(find(calls, 'abcdef123456')).toEqual([])
})
