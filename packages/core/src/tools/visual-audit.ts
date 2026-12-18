import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { LiveProject, LiveViewport, VisualFinding, VisualReport, VisualScreen, VisualSpec } from '../live-types'
import { redactAs } from '../secrets/redact-kinds'
import { isVisualSelector } from '../visual-selector'
import { openAuditBrowser } from './live-browser'
import { validLiveStack } from './live-stack'
import { frameworkEntry } from './framework-discovery'
import { reviewScreens, type VisionReviewer } from './vision-review'
import { WorkspaceReadError } from './work-read'

const sizes = [{ width: 1024, height: 720 }, { width: 390, height: 780 }] as const
const plain = (s: unknown, max: number): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= max && s.trim() === s &&
  !/[\p{Cc}\p{Cf}]/u.test(s) && redactAs(redactAs(s, 'command'), 'output') === s

function object(input: unknown, allowed: string[]): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const proto = Object.getPrototypeOf(input)
  return (proto === Object.prototype || proto === null) && Object.keys(input).every(key => allowed.includes(key))
}

const selector = (s: unknown) => isVisualSelector(s) && plain(s, 512)

export function validVisualSpec(spec: unknown): spec is VisualSpec {
  if (!object(spec, ['entry', 'clicks', 'expect', 'vision', 'repairLimit', 'stack'])) return false
  const { entry, clicks, expect, vision, repairLimit, stack } = spec
  if (stack !== undefined && !validLiveStack(stack)) return false
  if (vision !== undefined && (!object(vision, ['goal']) || !plain(vision.goal, 512))) return false
  if (repairLimit !== undefined && (typeof repairLimit !== 'number' || !Number.isInteger(repairLimit) ||
      repairLimit < 0 || repairLimit > 3)) return false
  if (!plain(entry, 512) || (stack?.framework ? frameworkEntry(stack) !== entry : !/\.html?$/i.test(entry)) || /[\\%?:#*<>"|]/.test(entry) ||
      entry.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') ||
        part.trim() !== part || /^(?:node_modules|private|secrets?)$/i.test(part))) return false
  if (clicks !== undefined && (!Array.isArray(clicks) || clicks.length > 10 ||
      Object.keys(clicks).length !== clicks.length || !Array.from(clicks).every(selector))) return false
  return expect === undefined || (object(expect, ['selector', 'text']) && selector(expect.selector) && plain(expect.text, 128))
}

export function failureVisual(spec: VisualSpec): VisualReport {
  return {
    entry: spec.entry, digest: '', passed: false,
    screens: sizes.map(size => ({ ...size, steps: 0, hash: '',
      issues: [{ code: 'unavailable', detail: 'Visual check unavailable. Reopen the revision and retry.' }] })),
  }
}

const describe: Partial<Record<VisualFinding['code'], string>> = {
  covered: 'The target was covered or moved on hover.',
  clipped: 'The expected text is clipped.',
  disabled: 'The target is disabled or cannot be activated.',
  missing: 'The target is missing, hidden, ambiguous, or not readable.',
  mismatch: 'Visible text did not match the expected result.',
}

async function screen(cwd: string, project: LiveProject, spec: VisualSpec,
  viewport: LiveViewport, signal: AbortSignal): Promise<VisualScreen & { jpeg: string }> {
  const browser = await openAuditBrowser(cwd, project, viewport, signal)
  try {
    const wait = (ms: number) => delay(ms, undefined, { signal })
    // Allow bounded hydration and short transitions. Report persistent
    // defects, not an empty first paint while the application starts up.
    const capture = async (check?: VisualSpec['expect']) => {
      await wait(80)
      let image = await browser.survey(check)
      if (!image.errors && (!image.pixels || image.issues.length)) {
        await wait(220)
        image = await browser.survey(check)
      }
      const { issues, jpeg, pixels, errors } = image
      if (!pixels) issues.push({ code: 'blank', detail: 'No visible variation in the rendered viewport.' })
      if (errors) issues.push({ code: 'runtime', detail: 'The page raised script or resource errors.' })
      return { issues, pixels, jpeg, hash: createHash('sha256').update(jpeg, 'base64').digest('hex') }
    }

    let steps = 0
    async function perform(target: string, expected?: string): Promise<VisualFinding | undefined> {
      let code = await browser.step(target, expected)
      for (const ms of [70, 150, 300]) {
        // Never retry a dispatched click or follow an element that moved
        // under the pointer. Each successful step sends exactly one click.
        if (code !== 'missing' && code !== 'disabled' && code !== 'mismatch') break
        await wait(ms)
        code = await browser.step(target, expected)
      }
      if (code) return { code, selector: target, detail: describe[code] ?? 'Cannot complete the visual check.' }
    }
    const first = await capture()
    if (first.issues.length || (!spec.clicks?.length && !spec.expect)) return { ...viewport, ...first, steps }
    let stopped: VisualFinding | undefined
    for (const action of spec.clicks ?? []) {
      stopped = await perform(action)
      if (stopped) break
      ++steps
    }
    if (!stopped && spec.expect) stopped = await perform(spec.expect.selector, spec.expect.text)
    const final = await capture(stopped ? undefined : spec.expect)
    // The expected value must survive the final paint, even if a transient
    // status briefly matched while an asynchronous update was in progress.
    if (!stopped && !final.issues.length && spec.expect) {
      const { selector, text } = spec.expect
      const code = await browser.step(selector, text)
      if (code) stopped = { code, selector, detail: 'The expected result was not stable through the final paint.' }
    }
    if (stopped) final.issues.unshift(stopped)
    return { ...viewport, ...final, steps }
  } finally {
    await browser.close()
  }
}

export async function auditVisual(cwd: string, project: LiveProject, spec: VisualSpec, signal?: AbortSignal,
  reviewer?: VisionReviewer): Promise<VisualReport> {
  if (!validVisualSpec(spec) || project.entry !== spec.entry || !/^[0-9a-f]{64}$/.test(project.digest) ||
      !!spec.stack !== !!project.readStack || !isDeepStrictEqual(spec.stack, project.stack))
    throw new WorkspaceReadError('Invalid visual acceptance request.')
  const request = structuredClone(spec)
  const timeout = AbortSignal.timeout(spec.stack?.framework ? 60_000 : 30_000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  const current = async (guard?: AbortSignal) => {
    guard?.throwIfAborted()
    if (!await project.current()) throw new WorkspaceReadError('The visual acceptance revision changed.')
    guard?.throwIfAborted()
  }
  const screens: VisualScreen[] = []
  const jpegs: string[] = []
  await current(stop)
  for (const size of sizes) {
    const { jpeg, ...measurement } = await screen(cwd, project, request, size, stop)
    screens.push(measurement)
    if (request.vision) jpegs.push(jpeg)
    await current(stop)
  }
  // Both browsers are closed. Use a separate time budget for the model and
  // revalidate permissions and revision after it answers. Its verdict cannot
  // remove deterministic findings, and no screenshot leaves this scope in a receipt.
  const review = request.vision && await reviewScreens(request.vision.goal, screens, jpegs, reviewer, signal)
  if (review) {
    await current(signal)
    for (const row of screens) {
      if (review.verdict === 'unavailable') row.issues.push({ code: 'unavailable', detail: review.summary })
      for (const issue of review.issues) if (issue.width === row.width) row.issues.push({ code: 'vision', detail: issue.detail })
    }
  }
  const passed = screens.every(s => !s.issues.length) && (!request.vision || review?.verdict === 'pass')
  return { entry: request.entry, digest: project.digest, passed, screens, ...(review ? { review } : {}) }
}
