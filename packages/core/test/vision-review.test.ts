import { createHash } from 'node:crypto'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { describe, expect, it, vi } from 'vitest'
import { imageSize } from '../src/context/images'
import { decodeJpeg } from '../src/context/jpeg-decode'
import { encodeJpeg } from '../src/context/jpeg-encode'
import type { LiveProject, VisualScreen } from '../src/live-types'
import { auditVisual, validVisualSpec } from '../src/tools/visual-audit'
import { reviewScreens } from '../src/tools/vision-review'

const entry = 'index.html'
const goal = '两种宽度下都要有蓝色的色块'
const vision = { goal }
const stack = { backend: 'api.mjs', frontend: 'front.mjs' }
const pass = { verdict: 'pass', summary: '两个尺寸都能看见蓝色色块。', issues: [] }
const issue = { width: 390, detail: '手机左上角显示红色色块。' }
const revise = { verdict: 'revise', summary: '手机端颜色不符。', issues: [issue] }
const native = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const site = (): LiveProject => ({
  entry, digest: 'f'.repeat(64), current: async () => true,
  assets: new Map([[entry, { mime: 'text/html', bytes: Buffer.from(
    '<!doctype html><canvas width=160 height=130></canvas><button id="show">Show</button>' +
    '<script>document.getElementById("show").onclick=()=>{const c=document.querySelector("canvas").getContext("2d");' +
    'c.fillStyle=innerWidth<500?"red":"blue";c.fillRect(0,0,160,130)}</script>',
  ) }]]),
})

// Real SDK adapter with an in-memory fetch, so no provider credential or
// paid network call is needed to verify the actual multimodal wire format.
function transport(content: string, finish = 'stop', beforeReply?: () => void | Promise<void>) {
  const onUsage = vi.fn()
  const requests: any[] = []
  const api = createOpenAICompatible({
    name: 'local', baseURL: 'http://localhost.invalid/v1',
    fetch: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      await beforeReply?.()
      return Response.json({
        id: 'review', model: 'vision',
        choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content, reasoning_content: 'discard this private text' } }],
        usage: { prompt_tokens: 881, completion_tokens: 27, total_tokens: 908 },
      })
    },
  })
  return { reviewer: { model: api.chatModel('vision'), id: 'local/vision', onUsage }, requests }
}

describe('vision review contract', () => {
  it('accepts only explicit host-selected settings and bounded repair limits', async () => {
    expect(validVisualSpec({ entry, stack, vision, repairLimit: 0 })).toBe(true)
    expect(validVisualSpec({ entry, vision, repairLimit: 3 })).toBe(true)
    for (const invalid of [
      { vision: true }, { vision: {} }, { vision: { goal: '  ' } }, { vision: { goal: 'x'.repeat(513) } },
      { vision: { goal: 'x\u202ey' } }, { vision: { goal, model: 'fake' } }, { vision: { goal, pass: true } },
      { stack: { ...stack, backend: 'https://host.invalid' } }, { stack: { ...stack, args: ['--eval'] } },
      { repairLimit: '2' }, { repairLimit: 4 }, { repairLimit: 1.5 }, { repairLimit: -1 },
    ]) expect(validVisualSpec({ entry, ...invalid })).toBe(false)
    await expect(auditVisual('.', site(), { entry, stack })).rejects.toThrow('Invalid')
    const runtime = { ...site(), stack, readStack: async () => undefined }
    await expect(auditVisual('.', runtime, { entry })).rejects.toThrow('Invalid')
    await expect(auditVisual('.', runtime, { entry, stack: { ...stack, backend: 'other.cjs' } })).rejects.toThrow('Invalid')
  })

  const screens: VisualScreen[] = []
  const frames = [[1024, 720], [390, 780]].map(([width, height]) => {
    const bytes = encodeJpeg({ width, height, channels: 3, pixels: new Uint8Array(width * height * 3) })
    screens.push({ width, height, steps: 0, hash: hash(bytes), issues: [] })
    return bytes.toString('base64')
  })
  it('never transmits missing, oversized, swapped or differently hashed images', async () => {
    const { requests, reviewer } = transport(JSON.stringify(pass))
    for (const pair of [[frames[0]], [...frames].reverse(), ['/9j/' + 'A'.repeat(4_500_000), frames[1]], ['', '']]) {
      expect((await reviewScreens(goal, screens, pair, reviewer)).verdict).toBe('unavailable')
    }
    const corrupt = [{ ...screens[0], hash: 'b'.repeat(64) }, screens[1]]
    expect((await reviewScreens(goal, corrupt, frames, reviewer)).verdict).toBe('unavailable')
    expect(requests).toHaveLength(0)
  })

  it('validates output schema and finish reason while accounting even for failed responses', async () => {
    for (const [text, reason] of [
      ['unknown', 'stop'], [JSON.stringify(pass), 'length'], [JSON.stringify(pass) + ' OK', 'stop'],
      ['{"verdict":"revise","verdict":"pass","issues":[],"summary":"all clear"}', 'stop'],
      ...[
        { ...pass, verdict: 'revise' }, { ...revise, verdict: 'pass' }, { ...pass, summary: 'x'.repeat(241) },
        { ...revise, issues: [{ ...issue, width: 375 }] }, { ...revise, issues: Array(7).fill(issue) },
        { ...pass, summary: 'OK\nsecret' }, { ...pass, summary: 'data:image/jpeg;base64,AAAA' },
        { ...pass, hashes: ['abc'] }, { ...pass, summary: '<think>private text</think>' },
      ].map(o => [JSON.stringify(o), 'stop']),
    ]) {
      const { requests, reviewer } = transport(text, reason)
      const result = await reviewScreens(goal, screens, frames, reviewer)
      expect(result).toMatchObject({ verdict: 'unavailable', inputTokens: 881, outputTokens: 27 })
      expect(JSON.stringify(result)).not.toMatch(/private text|secret|base64/)
      expect(requests).toHaveLength(1)
      expect(reviewer.onUsage).toHaveBeenCalledExactlyOnceWith(881, 27)
    }
    const valid = { ...pass, summary: 'The "summary": label and the screenshot are both legible.' }
    const { reviewer } = transport(JSON.stringify(valid))
    expect(await reviewScreens(goal, screens, frames, reviewer)).toMatchObject(valid)
  })

  it('omits SDK request bodies, error details and secrets, including on missing model or cancellation', async () => {
    const { reviewer } = transport('', 'stop', () => { throw Error('secret bytes ' + frames[0]) })
    const failure = await reviewScreens(goal, screens, frames, reviewer)
    expect(failure.verdict).toBe('unavailable')
    expect(JSON.stringify(failure)).not.toMatch(/secret|\/9j\//)
    expect((await reviewScreens(goal, screens, frames)).verdict).toBe('unavailable')
    const stop = new AbortController()
    const hang = transport('', 'stop', () => new Promise<void>(() => { stop.abort() }))
    await expect(reviewScreens(goal, screens, frames, hang.reviewer, stop.signal)).rejects.toThrow()
    expect(hang.requests).toHaveLength(1)
    expect(hang.reviewer.onUsage).not.toHaveBeenCalled()
  })

  it('bounds a stalled provider independently of the browser deadline', async () => {
    const clock = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal)
    try {
      const hang = transport('', 'stop', () => new Promise<void>(() => { clock.abort() }))
      const receipt = await reviewScreens(goal, screens, frames, hang.reviewer)
      expect(timeout).toHaveBeenCalledWith(90_000)
      expect(receipt).toMatchObject({ verdict: 'unavailable', summary: expect.stringContaining('timed out') })
      expect(hang.reviewer.onUsage).not.toHaveBeenCalled()
    } finally {
      timeout.mockRestore()
    }
  })
})

describe('private Chromium to multimodal model', () => {
  native('sends exactly two final composites after clicking, then maps findings to phone only', async () => {
    const { requests, reviewer } = transport(JSON.stringify(revise))
    const report = await auditVisual(process.cwd(), site(), { entry, vision, clicks: ['#show'] }, undefined, reviewer)
    expect(requests).toHaveLength(1)
    const request = requests[0]
    expect(request.tools).toBeUndefined()
    expect(request.messages.map((m: any) => m.role)).toEqual(['system', 'user'])
    const parts = request.messages[1].content
    expect(parts).toHaveLength(3)
    expect(JSON.parse(parts[0].text)).toEqual({ goal })
    for (const [index, screen] of report.screens.entries()) {
      const part = parts[index + 1]
      expect(part.type).toBe('image_url')
      expect(part.image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true)
      const image = Buffer.from(part.image_url.url.split(',')[1], 'base64')
      expect(hash(image)).toBe(screen.hash)
      expect(imageSize(image)).toEqual({ width: screen.width, height: screen.height })
      const decoded = decodeJpeg(image, 8)!
      const offset = (5 * decoded.width + 5) * 3
      expect(decoded.pixels[offset + (index ? 0 : 2)]).toBeGreaterThan(235)
      expect(decoded.pixels[offset + (index ? 2 : 0)]).toBeLessThan(20)
    }
    expect(report).toMatchObject({ passed: false, review: { ...revise, model: 'local/vision', hashes: report.screens.map(s => s.hash) },
      screens: [{ steps: 1, issues: [] }, { steps: 1, issues: [{ code: 'vision', detail: issue.detail }] }] })
    expect(JSON.stringify(report)).not.toMatch(/private text|jpeg|\/9j\/|base64/)
  })

  native('keeps host failures even on a model pass and discards stale receipts', async () => {
    const { reviewer } = transport(JSON.stringify(pass))
    const result = await auditVisual(process.cwd(), site(), { entry, vision, clicks: ['#missing'] }, undefined, reviewer)
    expect(result).toMatchObject({ passed: false, review: pass, screens: [
      { issues: [{ code: 'missing' }] }, { issues: [{ code: 'missing' }] },
    ] })
    let valid = true
    const stale = transport(JSON.stringify(pass), 'stop', () => { valid = false })
    await expect(auditVisual(process.cwd(), { ...site(), current: async () => valid }, { entry, vision }, undefined, stale.reviewer)).rejects.toThrow('changed')
  })

  native('fails closed when requested without a reviewer and sends nothing when disabled', async () => {
    const { requests, reviewer } = transport(JSON.stringify(pass))
    const blocked = await auditVisual(process.cwd(), site(), { entry, vision })
    expect(blocked).toMatchObject({ passed: false, review: { verdict: 'unavailable' }, screens: [
      { issues: [{ code: 'unavailable' }] }, { issues: [{ code: 'unavailable' }] },
    ] })
    const local = await auditVisual(process.cwd(), site(), { entry }, undefined, reviewer)
    expect(local.passed).toBe(true)
    expect(local.review).toBeUndefined()
    expect(requests).toHaveLength(0)
  })
})
