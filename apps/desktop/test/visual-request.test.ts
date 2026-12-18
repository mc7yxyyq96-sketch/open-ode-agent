import type { ChatItem } from '@ode/client'
import type { LiveView, VisualReport, VisualSpec } from '@ode/core'
import type { SplitCheck } from '@ode/server'
import { describe, expect, it } from 'vitest'
import { previousTeams, previewRoster, receiptSpec } from '../src/renderer/src/lib/visual-folds'
import { projectMark, visualRequest } from '../src/renderer/src/lib/visual-request'
import { markElement, liveBrief } from '../src/renderer/src/lib/live-mark'
import { canApply } from '../src/renderer/src/ui/SplitCheck'

const view: LiveView = { kind: 'view', entry: 'index.html', digest: 'a'.repeat(64), token: 'private_token', jpeg: 'embedded-pixels',
  files: ['index.html'], width: 1024, height: 720 }
const spec: VisualSpec = { entry: view.entry, clicks: ['#a', '#b'], expect: { selector: '#total', text: '10' } }
const task = (id: string, name = 'Split'): ChatItem => ({
  kind: 'tool', id, status: 'running', name, input: { adaptive: true },
  parallel: [
    { id: id + ':0', description: 'ticket page', status: 'running', branch: 'agent/split-1' },
    { id: id + ':1', description: 'theme', status: 'done', branch: 'agent/split-2' },
    { id: id + ':2', description: 'blocked', status: 'queued' },
  ],
} as ChatItem)
const check = { sessionId: 's', id: 'v', candidate: 'c', active: false, status: 'passed', exitCode: 0, toolCallId: 'dev',
  branches: ['agent/split-1','agent/split-2'], visual: spec } as SplitCheck
const report = { passed: true, digest: view.digest, entry: view.entry, screens: [1024,390].map(width =>
  ({ width, height: width === 390 ? 780 : 720, issues: [], hash: 'a'.repeat(64), steps: 2 })) } satisfies VisualReport

describe('trusted preview controls in the composer', () => {
  it('imports recorded clicks only, and does not use those clicks on a branch or another project', () => {
    const mark = projectMark(view, spec)!
    expect(visualRequest(mark, true)).toEqual({ spec })
    expect(projectMark(view, { ...spec, entry: 'other.html' })).toBeUndefined()
    const scoped = { ...view, source: { checkId: 'v' } }
    expect(projectMark(scoped, spec)).toBeUndefined()
    expect(markElement(scoped, { x: 2, y: 4, width: 8, height: 16, tag: 'div', label: '', selector: '#id' })).toBeUndefined()
    const text = liveBrief('implement', mark, true)
    expect(text).toContain('index.html')
    expect(text).not.toContain(view.token)
    expect(text).not.toContain(view.jpeg)
    expect(JSON.stringify(mark)).not.toContain('embedded-pixels')
  })
  it('refuses ambiguous targets, oversized paths and partial assertions', () => {
    const mark = projectMark(view, spec)!
    for (const edit of [{ selector: '' }, { expected: ' ' }, { expected: 'x'.repeat(129) }, { clicks: '#a\n'.repeat(11) },
      { selector: '#button,body' }, { clicks: 'input[value="secret"]' }, { clicks: '#a\n[data-id=?]' }]) {
      expect(visualRequest({ ...mark, visual: { ...mark.visual!, ...edit } }, true).error).toBeTruthy()
    }
    expect(visualRequest(projectMark(view)!, true)).toEqual({ spec: { entry: view.entry } })
    expect(visualRequest({ ...mark, visual: { ...mark.visual!, enabled: false } }, false)).toEqual({})
  })
  it('shows saved conditions only from well-formed output', () => {
    expect(receiptSpec(JSON.stringify({ visual: spec }) + '\nnotice')).toEqual(spec)
    for (const visual of [null, {}, { entry: 3 }, { entry: view.entry, clicks: [1] }, { ...spec, expect: 2 }])
      expect(receiptSpec(JSON.stringify({ visual }))).toBeUndefined()
  })
})

describe('per-call gallery provenance', () => {
  const old = task('first'), dev = task('dev')
  const approved = { previous: previousTeams([old]), entry: view.entry }
  it('accepts only the explicitly started development turn and a matching candidate', () => {
    const result = previewRoster([old, dev], [check], true, undefined, approved)
    expect(result.visualEntry).toBe(view.entry)
    expect(result.leaves.map(l => l.source)).toEqual([
      { toolCallId: 'dev', taskId: 'dev:0' }, { toolCallId: 'dev', taskId: 'dev:1' }, { checkId: check.id },
    ])
    expect(previewRoster([old, dev, task('next')], [check], true, undefined, approved).visualEntry).toBeUndefined()
    expect(previewRoster([old, dev], [check], false, { team: 'first' }).leaves).toHaveLength(2)
    expect(previewRoster([dev], [{ ...check, status: 'stale' }], true).leaves).toHaveLength(2)
  })
  it('does not derive a preview from an unrelated, denied, duplicate, or removed tool', () => {
    expect(previewRoster([task('a','WorkTeam')], [], true).leaves).toEqual([])
    expect(previewRoster([dev,dev], [], true).leaves).toEqual([])
    expect(previewRoster([{ ...dev, status: 'denied' } as ChatItem], [], true).leaves).toEqual([])
    expect(previewRoster([dev], [], true, { team: 'gone' }).leaves).toEqual([])
  })
  it('will not enable merge with a zero test exit alone, a stale report or a visual failure', () => {
    const branches = check.branches
    expect(canApply(check, branches)).toBe(false)
    expect(canApply({ ...check, visualReport: report, visualCandidate: 'older' }, branches)).toBe(false)
    const current = { ...check, visualReport: report, visualCandidate: 'c' }
    expect(canApply({ ...current, visualReport: { ...report, passed: false } }, branches)).toBe(false)
    expect(canApply(current, branches)).toBe(true)
    expect(canApply(current, [...branches].reverse())).toBe(false)
    expect(canApply({ ...check, visual: undefined }, branches)).toBe(true)
  })
})
