// @vitest-environment jsdom
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { LiveView, VisualSpec, VisualReport } from '@ode/core'
import type { SplitCheck } from '@ode/server'
import { setLangPref } from '../src/renderer/src/i18n'
import { displayReport, receiptSpec } from '../src/renderer/src/lib/visual-folds'
import { projectMark, visualRequest, type VisualDraft } from '../src/renderer/src/lib/visual-request'
import { cleanStack, validateStack } from '../src/renderer/src/lib/visual-stack'
import { VisualRequest } from '../src/renderer/src/ui/VisualRequest'
import { VisualReceipt } from '../src/renderer/src/ui/VisualReceipt'
import { inspectionLabel } from '../src/renderer/src/ui/VisionResult'
import { canApply } from '../src/renderer/src/ui/SplitCheck'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const model = 'custom/eyes'
const stack = { backend: 'api.mjs', frontend: 'web/index.cjs', files: ['data/table.json'] }
const entry = 'index.html'
const vision = { goal: '曲线与图例不重叠' }
const spec: VisualSpec = { entry, stack, vision, repairLimit: 3, clicks: ['#run'] }
const view: LiveView = { kind: 'view', entry, stack, width: 390, height: 780, files: [entry], token: 'private-token',
  jpeg: 'private-image', digest: 'a'.repeat(64) }
const mark = projectMark(view, spec)!
const report: VisualReport = {
  entry, digest: view.digest, passed: true, attempts: 3,
  screens: [{ width: 1024, height: 720, hash: 'b'.repeat(64), steps: 1, issues: [] },
    { width: 390, height: 780, hash: 'c'.repeat(64), steps: 1, issues: [] }],
  review: { verdict: 'pass', summary: '曲线和图例清晰。', model, hashes: ['b'.repeat(64),'c'.repeat(64)], issues: [] },
}
const check = { id: 'joint', branches: ['a','b'], status: 'passed', active: false, exitCode: 0,
  visual: spec, visualModel: model, visualReport: report, candidate: 'new', visualCandidate: 'new' } as SplitCheck

let root: Root, host: HTMLElement, latest: VisualDraft
const find = (id: string) => host.querySelector<HTMLInputElement>('[data-testid="visual-' + id + '"]')!
const toggle = (id: string) => act(() => find(id).click())

function Draft({ runtime, recipient }: { runtime: boolean; recipient?: string }) {
  const [value, update] = useState(mark.visual!)
  latest = value
  return h(VisualRequest, { value, update, disabled: false, runtime, model: recipient })
}

beforeEach(() => {
  setLangPref('zh-CN')
  host = document.createElement('section')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLangPref('en')
})

it('a live frame and recorded path cannot silently authorize sharing, project execution or extra repairs', () => {
  expect(visualRequest(mark, true)).toEqual({ spec: { entry, clicks: ['#run'] } })
  expect(mark.visual?.stack).toEqual(stack)
  expect(JSON.stringify(mark)).not.toContain('private-')
  act(() => root.render(h(Draft, { runtime: true, recipient: model })))
  toggle('options')
  expect(find('repairs').value).toBe('1')
  expect(find('vision').checked).toBe(false)
  expect(find('stack').checked).toBe(false)
  toggle('stack')
  expect(find('repairs').value).toBe('2')
  expect(find('frontend').value).toBe(stack.frontend)
  expect(find('backend').value).toBe(stack.backend)
  expect(find('files').value).toBe(stack.files[0])
  toggle('vision')
  expect(host.textContent).toContain(model)
  expect(host.textContent).toContain('截图')
  expect(visualRequest({ ...mark, visual: latest }, true).error).toBeTruthy()
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(find('goal'), vision.goal)
    find('goal').dispatchEvent(new Event('input', { bubbles: true }))
    find('repairs').value = '3'
    find('repairs').dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(visualRequest({ ...mark, visual: latest }, false)).toEqual({ spec })
  act(() => root.render(h(Draft, { runtime: true, recipient: 'other/model' })))
  expect(host.querySelector('[role=alert]')?.textContent).toContain('模型已改变')
  toggle('enable')
  toggle('enable')
  expect(visualRequest({ ...mark, visual: latest }, false)).toEqual({ spec: { entry, clicks: ['#run'] } })
})

it('keeps older servers on the offline workflow and hides sharing without a vision destination', () => {
  act(() => root.render(h(Draft, { runtime: false })))
  toggle('options')
  expect(find('stack')).toBeNull()
  expect(find('clicks').value).toBe('#run')
  act(() => root.render(h(Draft, { runtime: true })))
  expect(find('vision').disabled).toBe(true)
  expect(find('stack').disabled).toBe(false)
})

it('refuses malformed scripts, paths, goals and repair counts before a request', () => {
  const draft = { ...mark.visual!, launch: true, reviewModel: model, goal: vision.goal }
  for (const over of [{ frontend: '../web.js' }, { backend: 'node api.js' }, { backend: 'api;bad.js' },
    { files: ['API.MJS'] }, { files: ['private/a.json'] }, { files: ['/config.json'] }, { files: ['a.mts'] },
    { files: Array.from({ length: 25 }, (_, i) => i + '.js') }]) {
    expect(visualRequest({ ...mark, visual: { ...draft, stack: { ...stack, ...over } } }, false).error).toBeTruthy()
  }
  expect(cleanStack({ ...stack, files: ['', 'x.js  ', '  '] }).files).toEqual(['x.js'])
  expect(validateStack({ ...stack, files: ['e\u0301.js','é.js'] }, true)).toBeTruthy()
  for (const over of [{ repairLimit: 4 }, { repairLimit: -1 }, { repairLimit: 0.5 },
    { goal: 'x'.repeat(513) }, { goal: 'ab\u200ecd' }, { goal: '   ' }])
    expect(visualRequest({ ...mark, visual: { ...draft, ...over } }, false).error).toBeTruthy()
  expect(visualRequest({ ...mark, visual: { ...draft, repairLimit: 0 } }, false).spec?.repairLimit).toBe(0)
})

it('the candidate approval names both launchers, visual goal and exact screenshot recipient', () => {
  const waiting = { ...check, active: true, status: 'awaiting_test', visualReport: undefined } as SplitCheck
  act(() => root.render(h(VisualReceipt, { check: waiting })))
  const scope = find('scope').textContent!
  for (const word of [model, '截图', vision.goal, '允许一次', stack.backend, stack.frontend, stack.files[0]]) expect(scope).toContain(word)
  expect(find('review')).toBeNull()
  act(() => root.render(h(VisualReceipt, { check })))
  expect(find('review').textContent).toContain(report.review!.summary)
  expect(find('review').dataset.verdict).toBe('pass')
  expect(inspectionLabel(report, true, true)).toContain('第 3 轮')
  expect(inspectionLabel(report, true, false)).toContain('Round 3')
  expect(find('scope')).toBeNull()
  expect(find('receipt').dataset.result).toBe('pass')
})

it('rejects stale model verdicts, missing reviews, swapped frames and malformed receipts', () => {
  expect(receiptSpec(JSON.stringify({ visual: spec }))).toEqual(spec)
  for (const extra of [{ vision: { goal: {} } }, { stack: { files: [2] } }, { repairLimit: '3' }])
    expect(receiptSpec(JSON.stringify({ visual: { ...spec, ...extra } }))).toBeUndefined()
  expect(canApply(check, check.branches)).toBe(true)
  expect(canApply({ ...check, visualModel: 'other' }, check.branches)).toBe(false)
  expect(canApply({ ...check, visualReport: { ...report, review: undefined } }, check.branches)).toBe(false)
  for (const invalid of [{ verdict: 'revise' }, { summary: {} }, { issues: 'text' }, { model: 'data:image/jpeg' },
    { hashes: [...report.review!.hashes].reverse() }]) {
    const bad = { ...report, review: { ...report.review!, ...invalid } } as VisualReport
    expect(displayReport(bad)).toBeUndefined()
    expect(canApply({ ...check, visualReport: bad }, check.branches)).toBe(false)
  }
})
