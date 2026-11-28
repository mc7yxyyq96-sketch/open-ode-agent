// BL-203b: first-run tour + crash reports & feedback that stay on this computer (off until the user turns them on)
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIAG_LIMITS, ReportGate, crashReportMarkdown, feedbackText, isRepeat, makeCrashReport, makeFeedback, onboardingAuto, parseConsent, parseCrashLog, scrub, type DiagState } from '../src/shared/diagnostics'
import { DiagnosticsStore } from '../src/main/diagnostics-store'
import { TOUR_KEY, TOUR_STEPS, connectStatus, crashLine, diagSummary, loadTour, saveTour, shouldAutoTour } from '../src/renderer/src/lib/onboarding'
import { DiagnosticsSection, FeedbackDialog, OnboardingTour } from '../src/renderer/src/ui/Onboarding'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

afterEach(() => setLangPref('en'))
const HOME = '/home/yuze'
const ctx = { now: new Date('2026-11-01T08:00:00Z'), version: '0.9.0', platform: 'linux x64', home: HOME }
const mem = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('scrub hides secrets and the home folder', () => {
  it('keys, tokens, passwords, URL credentials and JWTs', () => {
    const s = scrub(
      `at ${HOME}/proj/a.ts sk-abcdefghijklmnopqrstuv ghp_abcdefghijklmnop1234 xoxb-1234567890-abc AIzaSyA1234567890abcdefghijk Bearer abc.def.ghi123 token=abc123 api_key: "zzz" https://me:pw@host.com/x eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N`,
      HOME,
    )
    expect(s).toContain('~/proj/a.ts')
    expect(s).not.toContain(HOME)
    for (const bad of ['abcdefghijklmnopqrstuv', 'ghp_abcdefghijklmnop1234', '1234567890-abc', 'SyA1234567890', 'abc.def.ghi123', 'abc123', 'zzz', 'me:pw', 'dozjgNry']) expect(s, bad).not.toContain(bad)
    expect(s).toContain('sk-[hidden]')
    expect(s).toContain('token=[hidden]')
    expect(s).toContain('[hidden-jwt]')
  })
  it('leaves ordinary text alone', () => {
    expect(scrub('Keyboard: shortcut Ctrl+K, author: Yuze, /home/yuzeother stays', HOME)).toBe('Keyboard: shortcut Ctrl+K, author: Yuze, /home/yuzeother stays')
  })
})

describe('crash reports (pure)', () => {
  it('makeCrashReport scrubs, clips and drops empties', () => {
    const r = makeCrashReport({ source: 'renderer', kind: 'TypeError', message: `boom in ${HOME}/x token=s3cr3t`, stack: `at ${HOME}/y.js` }, ctx)!
    expect(r).toMatchObject({ source: 'renderer', kind: 'TypeError', message: 'boom in ~/x token=[hidden]', stack: 'at ~/y.js', version: '0.9.0', at: '2026-11-01T08:00:00.000Z' })
    expect(makeCrashReport({ source: 'weird', message: 'x' }, ctx)!.source).toBe('other')
    expect(makeCrashReport({ source: 'main', message: '   ' }, ctx)).toBeNull()
    expect(makeCrashReport({ source: 'main', message: 'y'.repeat(5000) }, ctx)!.message.length).toBe(DIAG_LIMITS.message)
  })
  it('parseCrashLog skips half-written lines; isRepeat / ReportGate stop loops', () => {
    const a = makeCrashReport({ source: 'main', message: 'a' }, ctx)!
    expect(parseCrashLog(JSON.stringify(a) + '\n{"at":"x' + '\n\n')).toEqual([a])
    expect(isRepeat([a], { ...a, at: '2026-11-01T08:00:30.000Z' })).toBe(true)
    expect(isRepeat([a], { ...a, at: '2026-11-01T08:02:00.000Z' })).toBe(false)
    expect(isRepeat([a], { ...a, source: 'gpu' })).toBe(false)
    const g = new ReportGate(2)
    expect([g.allow(0), g.allow(1), g.allow(2), g.allow(61_000)]).toEqual([true, true, false, true])
  })
  it('consent is off unless explicitly on', () => {
    expect(parseConsent(null)).toEqual({ crashReports: false })
    expect(parseConsent('{"crashReports":"yes"}')).toEqual({ crashReports: false })
    expect(parseConsent('{"crashReports":true,"decidedAt":"t"}')).toEqual({ crashReports: true, decidedAt: 't' })
  })
  it('feedback is scrubbed; crash lines only when asked; copy text and markdown', () => {
    const c = makeCrashReport({ source: 'server', kind: 'exit', message: 'died', stack: 'S' }, ctx)!
    const f = makeFeedback({ kind: 'idea', text: ` my key sk-abcdefghijklmnopqrstuv in ${HOME} `, includeCrashes: true }, { ...ctx, crashes: [c] })!
    expect(f.text).toBe('my key sk-[hidden] in ~')
    expect(f.crashes).toEqual([{ at: c.at, source: 'server', kind: 'exit', message: 'died' }])
    expect(makeFeedback({ kind: 'nope', text: 'x' }, { ...ctx, crashes: [c] })).toMatchObject({ kind: 'other' })
    expect(makeFeedback({ text: 'x' }, { ...ctx, crashes: [c] })!.crashes).toBeUndefined()
    expect(makeFeedback({ text: ' ' }, { ...ctx, crashes: [] })).toBeNull()
    const txt = feedbackText(f)
    expect(txt).toContain('Ode Agent 0.9.0 · linux x64')
    expect(txt).toContain('Feedback: Idea')
    expect(txt).toContain('Recent crash reports (1)')
    expect(crashReportMarkdown([c], ctx)).toContain('```\nS\n```')
  })
  it('the tour opens by itself only in installed builds unless forced', () => {
    expect(onboardingAuto(true, undefined)).toBe(true)
    expect(onboardingAuto(false, undefined)).toBe(false)
    expect(onboardingAuto(false, '1')).toBe(true)
    expect(onboardingAuto(true, '0')).toBe(false)
  })
})

describe('DiagnosticsStore (temp folder)', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
  const make = () => {
    const root = mkdtempSync(join(tmpdir(), 'diag-'))
    dirs.push(root)
    let t = Date.parse('2026-11-01T08:00:00Z')
    const s = new DiagnosticsStore(join(root, 'diagnostics'), { version: '0.9.0', platform: 'linux', home: HOME, now: () => new Date(t) })
    return { s, dir: join(root, 'diagnostics'), tick: (ms: number) => (t += ms) }
  }
  it('writes nothing while off (the default)', () => {
    const { s, dir } = make()
    expect(s.enabled).toBe(false)
    expect(s.record({ source: 'main', message: 'boom' })).toBeNull()
    expect(existsSync(dir)).toBe(false)
  })
  it('records once on, keeps the choice, private file modes', () => {
    const { s, dir, tick } = make()
    s.setEnabled(true)
    expect(s.record({ source: 'main', message: `boom ${HOME}/a` })!.message).toBe('boom ~/a')
    expect(s.record({ source: 'main', message: `boom ${HOME}/a` })).toBeNull() // repeat
    tick(61_000)
    expect(s.record({ source: 'main', message: `boom ${HOME}/a` })).not.toBeNull()
    expect(s.crashes()).toHaveLength(2)
    expect(readFileSync(join(dir, 'crashes.jsonl'), 'utf8')).not.toContain(HOME)
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(join(dir, 'settings.json')).mode & 0o777).toBe(0o600)
    }
    const again = new DiagnosticsStore(dir, { version: '0.9.0', platform: 'linux' })
    expect(again.enabled).toBe(true)
    expect(again.decidedAt).toBe('2026-11-01T08:00:00.000Z')
  })
  it('rate-limits a crash loop and caps the file at the newest entries', () => {
    const { s, tick } = make()
    s.setEnabled(true)
    let saved = 0
    for (let i = 0; i < 30; i++) if (s.record({ source: 'renderer', message: `e${i}` })) saved++
    expect(saved).toBe(DIAG_LIMITS.perMinute)
    for (let i = 0; i < DIAG_LIMITS.entries + 20; i++) {
      tick(7_000)
      s.record({ source: 'renderer', message: `late${i}` })
    }
    const list = s.crashes()
    expect(list).toHaveLength(DIAG_LIMITS.entries)
    expect(list.at(-1)!.message).toBe(`late${DIAG_LIMITS.entries + 19}`)
  })
  it('feedback is saved even with crash reports off; clear keeps the switch', () => {
    const { s } = make()
    expect(s.saveFeedback({ kind: 'bug', text: 'password=hunter2 broke' })!.text).toBe('password=[hidden] broke')
    expect(s.feedbackCount()).toBe(1)
    s.setEnabled(true)
    s.record({ source: 'gpu', message: 'lost' })
    s.clear('crashes')
    expect(s.crashes()).toEqual([])
    expect(s.feedbackCount()).toBe(1)
    s.clear('all')
    expect(s.feedbackCount()).toBe(0)
    expect(s.enabled).toBe(true)
  })
})

const cfg = (providers: any[]) => ({ version: '0.9.0', providers }) as any
const diag = (over: Partial<DiagState> = {}): DiagState => ({ crashReports: false, crashes: [], feedback: 0, folder: '~/.config/Ode Agent/diagnostics', onboardingAuto: true, ...over })

describe('tour helpers', () => {
  it('saves progress; opens by itself once, for new users only', () => {
    const st = mem()
    expect(loadTour(st)).toEqual({ v: 1, step: 0 })
    saveTour(st, { v: 1, step: 2 })
    expect(loadTour(st)).toEqual({ v: 1, step: 2 })
    st.setItem(TOUR_KEY, '{"v":1,"step":99,"done":"t","skipped":true}')
    expect(loadTour(st)).toEqual({ v: 1, step: TOUR_STEPS.length - 1, done: 't', skipped: true })
    st.setItem(TOUR_KEY, 'garbage')
    expect(loadTour(st)).toEqual({ v: 1, step: 0 })
    expect(shouldAutoTour({ v: 1, step: 0 }, true, 0)).toBe(true)
    expect(shouldAutoTour({ v: 1, step: 0 }, false, 0)).toBe(false)
    expect(shouldAutoTour({ v: 1, step: 0 }, true, 3)).toBe(false)
    expect(shouldAutoTour({ v: 1, step: 1, done: 't' }, true, 0)).toBe(false)
  })
  it('connect status: waiting, demo only, connected', () => {
    expect(connectStatus(undefined).tone).toBe('wait')
    expect(connectStatus(cfg([{ id: 'mock', available: true }])).tone).toBe('warn')
    const ok = connectStatus(cfg([{ id: 'mock', available: true }, { id: 'deepseek', available: true }, { id: 'openai', available: false }]))
    expect(ok).toMatchObject({ tone: 'ok', ready: ['DeepSeek'], title: 'Connected: DeepSeek' })
  })
  it('diagnostics summary lines (en + zh)', () => {
    expect(diagSummary(undefined).on).toBe(false)
    expect(diagSummary(diag()).title).toBe('Off: nothing is recorded')
    const c = makeCrashReport({ source: 'server', message: 'x' }, ctx)!
    expect(diagSummary(diag({ crashes: [c] })).detail).toBe('1 older report is still saved. Clear it any time.')
    expect(diagSummary(diag({ crashReports: true, crashes: [c, c] })).title).toBe('2 crash reports saved on this computer')
    expect(crashLine(c).source).toBe('Agent server')
    setLangPref('zh-CN')
    expect(diagSummary(diag({ crashReports: true })).title).toBe('已开启：目前没有崩溃')
    expect(crashLine(c).source).toBe('智能体服务')
  })
})

describe('rendering', () => {
  const props = (step: number) => ({
    step,
    config: cfg([{ id: 'mock', available: true }]),
    diag: diag(),
    theme: { pref: 'system' as const, set: () => {} },
    lang: { pref: 'system' as const, set: () => {} },
    onStep: () => {},
    onClose: () => {},
    onConnect: () => {},
    onOpenFolder: () => {},
  })
  it('every tour step renders, with progress and a way out', () => {
    const htmls = TOUR_STEPS.map((_, i) => renderToStaticMarkup(createElement(OnboardingTour, props(i))))
    expect(htmls[0]).toContain('Step 1 of 4')
    expect(htmls[0]).toContain('Skip tour')
    expect(htmls[1]).toContain('No model provider connected yet')
    expect(htmls[2]).toContain('It asks before it acts')
    expect(htmls[3]).toContain('Keep crash reports on this computer')
    expect(htmls[3]).toContain('data-testid="onb-done"')
    expect(htmls[3]).not.toContain('checked=""')
    expect(htmls[0]).toContain('data-testid="onb-next"')
  })
  it('zh tour, About section and feedback box', () => {
    setLangPref('zh-CN')
    const tour = renderToStaticMarkup(createElement(OnboardingTour, props(3)))
    expect(tour).toContain('第 4 步，共 4 步')
    expect(tour).toContain('在本机保存崩溃报告')
    const sec = renderToStaticMarkup(createElement(DiagnosticsSection, { diag: diag({ crashReports: true }), onFeedback: () => {}, onTour: () => {} }))
    expect(sec).toContain('崩溃报告与反馈')
    expect(sec).toContain('再看一遍欢迎引导')
    const fb = renderToStaticMarkup(createElement(FeedbackDialog, { diag: diag(), version: '0.9.0', onClose: () => {} }))
    expect(fb).toContain('保存反馈')
    expect(fb).toContain('0.9.0')
  })
  it('About section in en lists recent crashes', () => {
    const c = makeCrashReport({ source: 'renderer', kind: 'TypeError', message: 'x is undefined' }, ctx)!
    const sec = renderToStaticMarkup(createElement(DiagnosticsSection, { diag: diag({ crashReports: true, crashes: [c] }), onFeedback: () => {} }))
    expect(sec).toContain('1 crash report saved on this computer')
    expect(sec).toContain('x is undefined')
    expect(sec).toContain('Window')
  })
  it('every new string has a zh translation with the same placeholders', () => {
    const keys = ['Step {n} of {total}', 'Saved in {folder}. Keys, tokens and your home folder are hidden. Nothing is uploaded.', 'Adds the app version ({v}) and your system. Keys and tokens are hidden.', 'Include the last {n} crash reports (message only)', 'Connected: {names}', 'Recent crash reports ({n})', 'Saved to {path}']
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const k of keys) expect(ph((ZH_CN as Record<string, string>)[k] ?? ''), k).toEqual(ph(k))
  })
})
