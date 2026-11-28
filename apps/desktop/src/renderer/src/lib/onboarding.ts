// BL-203b: the first-run tour (language & look → connect a model → you stay in control → crash reports & feedback).
// Pure helpers: what is saved on this device, when the tour opens by itself, what the connect step says, and the
// About page's "Crash reports & feedback" lines.
import type { ConfigResponse } from '@ode/server'
import { DUMP_PROCESS_LABEL, SOURCE_LABEL, type CrashReport, type DiagState, type FeedbackEntry, type NativeDump } from '../../../shared/diagnostics'
import { t, tn } from '../i18n'
import { formatBytes } from '../../../shared/data-folder'

export const TOUR_KEY = 'agent.onboarding'
export const TOUR_STEPS = ['welcome', 'connect', 'control', 'privacy'] as const
export type TourStep = (typeof TOUR_STEPS)[number]
export type TourSaved = { v: 1; step: number; done?: string; skipped?: boolean }

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>

export function loadTour(storage: Storage | undefined): TourSaved {
  try {
    const v = JSON.parse(storage?.getItem(TOUR_KEY) ?? '') as Partial<TourSaved>
    if (v?.v !== 1) return { v: 1, step: 0 }
    const step = Number.isInteger(v.step) ? Math.min(Math.max(v.step!, 0), TOUR_STEPS.length - 1) : 0
    return { v: 1, step, ...(typeof v.done === 'string' ? { done: v.done } : {}), ...(v.skipped === true ? { skipped: true } : {}) }
  } catch {
    return { v: 1, step: 0 }
  }
}
export const saveTour = (storage: Storage | undefined, s: TourSaved) => storage?.setItem(TOUR_KEY, JSON.stringify(s))

/** Opens by itself once: installed builds (or ODE_AGENT_ONBOARDING=1), never finished or skipped, and no chats yet
 *  (someone upgrading with chats already knows the app). */
export const shouldAutoTour = (saved: TourSaved, auto: boolean, sessions: number) => auto && !saved.done && sessions === 0

/** The connect step: which real providers are ready, or that only the offline demo model is there. */
export function connectStatus(config: ConfigResponse | undefined): { ready: string[]; tone: 'ok' | 'warn' | 'wait'; title: string; detail: string } {
  if (!config) return { ready: [], tone: 'wait', title: t('Looking for model providers…'), detail: '' }
  const ready = config.providers.filter((p) => p.id !== 'mock' && p.available).map((p) => p.label ?? NAMES[p.id] ?? p.id)
  if (ready.length)
    return { ready, tone: 'ok', title: t('Connected: {names}', { names: ready.join(', ') }), detail: t('You can add more or change keys any time in Connections.') }
  return {
    ready,
    tone: 'warn',
    title: t('No model provider connected yet'),
    detail: t('DeepSeek is the low-cost choice: most tasks cost a few cents. Your key is encrypted with the OS keychain and only the local agent server sees it.'),
  }
}
const NAMES: Record<string, string> = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', qwen: 'Qwen', kimi: 'Kimi', glm: 'GLM', ollama: 'Ollama', openrouter: 'OpenRouter' }

/** The "Crash reports & feedback" section's status line. */
export function diagSummary(d: DiagState | undefined): { on: boolean; title: string; detail: string } {
  if (!d) return { on: false, title: t('Crash reports aren’t available here'), detail: t('Open Ode Agent on your computer to manage them.') }
  if (!d.crashReports)
    return { on: false, title: t('Off: nothing is recorded'), detail: d.crashes.length ? tn(d.crashes.length, '{n} older report is still saved. Clear it any time.', '{n} older reports are still saved. Clear them any time.') : t('Turn it on to keep a short report on this computer when something breaks.') }
  return {
    on: true,
    title: d.crashes.length ? tn(d.crashes.length, '{n} crash report saved on this computer', '{n} crash reports saved on this computer') : t('On: no crashes so far'),
    detail: t('Saved in {folder}. Keys, tokens and your home folder are hidden. Nothing is uploaded.', { folder: d.folder }),
  }
}

/** BL-203j: one row per saved note in About: what kind, a one-line preview. */
const FEEDBACK_KIND_LABEL: Record<string, string> = { bug: 'Something broke', idea: 'Idea', other: 'Other' }
export function feedbackLine(f: FeedbackEntry): { kind: string; preview: string; at: string } {
  const preview = f.text.replace(/\s+/g, ' ').trim()
  return { kind: t(FEEDBACK_KIND_LABEL[f.kind] ?? 'Other'), preview: preview.length > 140 ? preview.slice(0, 139) + '…' : preview, at: f.at }
}

/** One line per crash, newest first. */
export const crashLine = (c: CrashReport) => ({ source: t(SOURCE_LABEL[c.source] ?? 'Other'), what: c.kind, message: c.message, at: c.at })

/** BL-203i: the "Native crash dumps" block: shown once there is something to say (dumps saved, or the switch on). */
export function dumpSummary(d: DiagState | undefined): { show: boolean; tone: 'ok' | 'warn' | 'off'; title: string; detail: string } {
  const dumps = d?.dumps ?? []
  const mode = d?.native ?? 'off'
  if (!d || (mode === 'off' && !dumps.length)) return { show: false, tone: 'off', title: '', detail: '' }
  const total = formatBytes(dumps.reduce((n, x) => n + x.size, 0))
  const saved = tn(dumps.length, '{n} dump saved ({size})', '{n} dumps saved ({size})', { size: total })
  if (mode === 'off') return { show: true, tone: 'off', title: saved, detail: t('Crash reports are off, so no new dumps are kept. Delete these any time.') }
  if (mode === 'restart')
    return { show: true, tone: 'warn', title: dumps.length ? saved : t('Watching for hard crashes'), detail: t('Restart Ode Agent once so windows that were already open are covered too.') }
  return { show: true, tone: 'ok', title: dumps.length ? saved : t('Watching for hard crashes: none so far'), detail: t('If the app, a window or graphics crashes outright, a dump is saved here.') }
}

/** One row per dump, newest first. */
export const dumpLine = (x: NativeDump) => ({ process: t(DUMP_PROCESS_LABEL[x.process] ?? 'Other'), size: formatBytes(x.size), at: x.at })
