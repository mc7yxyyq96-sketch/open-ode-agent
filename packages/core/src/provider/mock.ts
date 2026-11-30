import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { IMAGE_TOKEN_ESTIMATE } from '../context/images'

export interface MockStep {
  /** assistant text for this step (streamed word by word) */
  text?: string
  /** chain-of-thought streamed as reasoning parts before the text */
  reasoning?: string
  toolCalls?: Array<{ name: string; input: Record<string, unknown> }>
  /** the first N requests for this step fail with a dropped connection (ECONNRESET), to show retries / resume waits */
  dropConnection?: number
  /** the model says nothing for this long before the step (a hung provider call, for a bot that looks stuck); Stop ends it */
  hangMs?: number
  /** the first `times` requests for this step fail with this HTTP status (429 rate limit, 5xx server error) */
  httpError?: { status: number; times: number; message?: string }
}

/**
 * A script is either a flat list of steps for the first user turn, or a list of
 * turns (one list of steps per user message).
 */
export type MockScript =
  | MockStep[]
  | {
      turns: MockStep[][]
      /** reply to context-compaction requests (default: a short generated summary) */
      summary?: string
      /**
       * turns played once the context holds a compaction summary. Turn 0 is the summary itself
       * (a turn compacted mid-way continues here), turn 1 the first user message after it, and so on.
       */
      afterCompaction?: MockStep[][]
      /**
       * sub-agent runs (Task tool): the first entry whose `match` occurs in the child's prompt plays its
       * steps; unmatched children get a short generated report
       */
      subagents?: Array<{ match: string; steps: MockStep[] }>
      /** reply to commit-message draft requests (default: generated from the file list) */
      commitMessage?: string
      /** reply to /refine review requests (default: one generated rule suggestion as JSON) */
      refine?: string
      /** reply to `ode optimize` reflection requests (default: the current file plus one generated line) */
      optimize?: string
      /** reply to harness-evolution proposal requests (default: one generated edit of skills/working-notes/SKILL.md) */
      evolve?: string
      /** reply to vision-relay requests (default: generated from the image's name, type and size) */
      imageDescription?: string
      /**
       * replies to side-chat questions: one text for all, or the first entry whose `match` occurs in the
       * question (default: a short generated answer naming the question and the chat's latest user message)
       */
      sideChat?: string | Array<{ match: string; text: string }>
      /**
       * Auto-review answers: one JSON text for all, or the first entry whose `match` occurs in the reviewed
       * action (default: {"decision":"ask"} — a mock never waves a step through unless the script says so)
       */
      autoReview?: string | Array<{ match: string; text: string }>
      /** per-model turns (key = model id), so best-of-N runs on different "models" can differ */
      models?: Record<string, MockStep[][]>
      /** (tests / demos): steps for the latest user message when it contains `match` (first hit wins), e.g. one per attempt approach */
      byPrompt?: Array<{ match: string; steps: MockStep[] }>
      /** (tests): every request any model built from this script gets is also pushed here (system prompt, tools) */
      record?: LanguageModelV4CallOptions[]
    }

/**
 * Deterministic LanguageModelV4 used for tests and demos. It plays back a script:
 * the step is chosen from the conversation itself (user-turn index and the number
 * of assistant messages since the last user message), so it is fully stateless.
 */
export class ScriptedMockModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const
  readonly provider = 'mock'
  readonly modelId: string
  readonly supportedUrls = {}
  readonly calls: LanguageModelV4CallOptions[] = []
  /**
   * Tool-call ids must stay unique across model instances: a session rebuilt mid-chat (settings toggle, server
   * restart) gets a fresh mock whose call count starts again, and reused ids made old tool rows look "waiting".
   */
  private readonly idTag = Math.random().toString(36).slice(2, 8)
  private turns: MockStep[][]
  private after: MockStep[][]
  private summary?: string
  private subagents: Array<{ match: string; steps: MockStep[] }>
  private commitMessage?: string
  private refine?: string
  private optimize?: string
  private evolve?: string
  private imageDescription?: string
  private sideChat?: string | Array<{ match: string; text: string }>
  private autoReview?: string | Array<{ match: string; text: string }>
  private record?: LanguageModelV4CallOptions[]
  private byPrompt: Array<{ match: string; steps: MockStep[] }>

  constructor(script?: MockScript, opts: { modelId?: string; chunkDelayMs?: number; noReasoning?: boolean } = {}) {
    this.modelId = opts.modelId ?? 'scripted'
    this.turns = !script ? [] : Array.isArray(script) ? [script] : (script.models?.[this.modelId] ?? script.turns)
    this.after = !script || Array.isArray(script) ? [] : (script.afterCompaction ?? [])
    this.summary = !script || Array.isArray(script) ? undefined : script.summary
    this.subagents = !script || Array.isArray(script) ? [] : (script.subagents ?? [])
    this.commitMessage = !script || Array.isArray(script) ? undefined : script.commitMessage
    this.refine = !script || Array.isArray(script) ? undefined : script.refine
    this.optimize = !script || Array.isArray(script) ? undefined : script.optimize
    this.evolve = !script || Array.isArray(script) ? undefined : script.evolve
    this.imageDescription = !script || Array.isArray(script) ? undefined : script.imageDescription
    this.sideChat = !script || Array.isArray(script) ? undefined : script.sideChat
    this.autoReview = !script || Array.isArray(script) ? undefined : script.autoReview
    this.record = !script || Array.isArray(script) ? undefined : script.record
    this.byPrompt = !script || Array.isArray(script) ? [] : (script.byPrompt ?? [])
    this.delay = opts.chunkDelayMs ?? 0
    this.noReasoning = !!opts.noReasoning
  }
  /** thinking turned off: scripted reasoning is not streamed */
  private noReasoning: boolean
  private delay: number
  private drops = new WeakMap<MockStep, number>()

  private pick(options: LanguageModelV4CallOptions): MockStep {
    const prompt = options.prompt
    const textOf = (m: (typeof prompt)[number]) =>
      m.role === 'user' ? m.content.map((p) => (p.type === 'text' ? p.text : '')).join('') : typeof m.content === 'string' ? m.content : ''
    const sys = prompt.find((m) => m.role === 'system')
    if (sys && textOf(sys).startsWith('You are compacting')) {
      const n = (textOf(prompt[prompt.length - 1]).match(/^\[(user|assistant|tool call|tool result)\]/gm) ?? []).length
      return { text: this.summary ?? `(mock) Summary of ${n} transcript lines.` }
    }
    if (sys && textOf(sys).startsWith('You are describing an image')) {
      if (this.imageDescription) return { text: this.imageDescription }
      const last = prompt[prompt.length - 1]
      const file: any = last.role === 'user' ? last.content.find((p) => p.type === 'file') : undefined
      const data = file?.data
      const b64 = typeof data === 'string' ? data : typeof data?.data === 'string' ? data.data : ''
      const bytes = b64 ? Buffer.from(b64, 'base64').byteLength : data instanceof Uint8Array ? data.byteLength : 0
      return { text: `(mock) ${file?.mediaType ?? 'image'} ${file?.filename ?? 'image'}, ${bytes} bytes: a small test picture.` }
    }
    if (sys && textOf(sys).startsWith('You are reviewing a coding-agent session')) {
      if (this.refine !== undefined) return { text: this.refine }
      return { text: JSON.stringify({ proposals: [{ kind: 'rule', title: '(mock) Run the tests before finishing', text: 'Run the project test command and read its result before saying a task is done.', scope: 'project', why: 'The chat ended with a passing test run.' }] }) }
    }
    if (sys && textOf(sys).startsWith('You are improving one instruction file of a coding agent')) {
      if (this.optimize !== undefined) return { text: this.optimize }
      const cur = /<current_file>\n([\s\S]*?)\n<\/current_file>/.exec(textOf(prompt[prompt.length - 1]))?.[1] ?? ''
      return { text: `<new_file>\n${cur.replace(/\s+$/, '')}\n- (mock) Run the project's tests and read the result before you finish.\n</new_file>` }
    }
    if (sys && textOf(sys).startsWith('You are evolving the harness of a coding agent')) {
      if (this.evolve !== undefined) return { text: this.evolve }
      const cur = /<file path="skills\/working-notes\/SKILL\.md">\n([\s\S]*?)\n<\/file>/.exec(textOf(prompt[prompt.length - 1]))?.[1] ?? ''
      const text = `${cur.replace(/\s+$/, '')}\n${(cur.match(/^\d+\./gm)?.length ?? 0) + 1}. (mock) Say which command you ran to check the change.\n`
      return { text: JSON.stringify({ edits: [{ path: 'skills/working-notes/SKILL.md', text, hypothesis: '(mock) naming the check command makes the agent run it' }] }) }
    }
    if (sys && textOf(sys).startsWith('You are writing a git commit message')) {
      if (this.commitMessage) return { text: this.commitMessage }
      const files = /Files \([^)]*\):\n([\s\S]*?)\n\n/.exec(textOf(prompt[prompt.length - 1]))?.[1]?.split('\n').filter(Boolean) ?? []
      const names = files.map((l) => l.split(' ').pop()!.split('/').pop()!)
      const subject = !names.length ? 'Update files' : names.length <= 2 ? `Update ${names.join(' and ')}` : `Update ${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      return { text: `${subject}\n\n${files.map((l) => `- ${l}`).join('\n')}` }
    }
    if (sys && textOf(sys).startsWith('You are writing a GitHub pull request')) {
      // title from the branch, bullets from the commits and chat notes
      const u = textOf(prompt[prompt.length - 1])
      const branch = /^Branch: (\S+)/m.exec(u)?.[1] ?? 'branch'
      const commits = /Commits:\n([\s\S]*?)\n\n/.exec(u)?.[1]?.split('\n').filter(Boolean) ?? []
      const notes = /What the user asked for in the chat:\n([\s\S]*?)\n\n/.exec(u)?.[1]?.split('\n').filter(Boolean) ?? []
      const words = branch.replace(/^[^/]*\//, '').replace(/[-_]+/g, ' ')
      return { text: `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}\n\n## Summary\n${[...commits, ...notes].join('\n')}\n\n## Testing\n- (mock) pnpm test` }
    }
    if (sys && textOf(sys).startsWith('You are answering a side question')) {
      // the question is the tail of the last user message; the reference block is the first one
      const lastMsg = prompt[prompt.length - 1]
      const q = (textOf(lastMsg).split('\n\n').pop() ?? '').trim()
      if (typeof this.sideChat === 'string') return { text: this.sideChat }
      const hit = this.sideChat?.find((a) => q.includes(a.match))
      if (hit) return { text: hit.text }
      const ref = textOf(prompt.find((m) => m.role === 'user')!)
      const users = ref.match(/^\[user\] .*$/gm) ?? []
      const latest = users.length ? users[users.length - 1].slice(7, 87) : ''
      const asked = Math.max(0, prompt.filter((m) => m.role === 'user').length - 2)
      return { text: `(mock) Side answer to "${q.slice(0, 80)}": the chat has ${users.length} user message${users.length === 1 ? '' : 's'}${latest ? `, latest "${latest}"` : ''}.${asked ? ` (${asked} earlier side question${asked === 1 ? '' : 's'})` : ''}` }
    }
    if (sys && textOf(sys).startsWith('You are the safety reviewer')) {
      const action = /<action>([\s\S]*)<\/action>/.exec(textOf(prompt[prompt.length - 1]))?.[1] ?? ''
      const hit = typeof this.autoReview === 'string' ? this.autoReview : this.autoReview?.find((a) => action.includes(a.match))?.text
      return { text: hit ?? '{"decision":"ask","reason":"（mock）需要你确认"}' }
    }
    if (sys && textOf(sys).startsWith('You are a sub-agent')) {
      const firstUser = prompt.find((m) => m.role === 'user')
      const brief = firstUser ? textOf(firstUser) : ''
      const step = prompt.filter((m) => m.role === 'assistant').length
      const hit = this.subagents.find((a) => brief.includes(a.match))
      const scripted = hit?.steps[step]
      if (scripted) return scripted
      const role = /\(role: ([\w-]+)\)/.exec(textOf(sys))?.[1] ?? 'sub'
      return { text: `(mock) ${role} agent report: ${brief.slice(0, 80)}` }
    }
    const userIdx = prompt.map((m, i) => (m.role === 'user' ? i : -1)).filter((i) => i >= 0)
    const compacted = userIdx.length > 0 && textOf(prompt[userIdx[0]]).startsWith('<context-summary>')
    const turn = userIdx.length - 1
    const last = userIdx[userIdx.length - 1] ?? -1
    const step = prompt.slice(last + 1).filter((m) => m.role === 'assistant').length
    const lastUser = prompt[last]
    const hit = lastUser && lastUser.role === 'user' ? this.byPrompt.find((b) => textOf(lastUser).includes(b.match)) : undefined
    const scripted = hit ? hit.steps[step] : (compacted ? this.after : this.turns)[turn]?.[step]
    if (scripted) return scripted
    const userText =
      lastUser && lastUser.role === 'user'
        ? // hidden notes for the agent (<system-reminder> parts) are not part of what the user said
          lastUser.content.map((p) => (p.type === 'text' && !p.text.startsWith('<system-reminder>') ? p.text : '')).join('')
        : ''
    return { text: step === 0 ? `(mock) You said: ${userText}` : '(mock) Done.' }
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<any> {
    this.calls.push(options)
    this.record?.push(options)
    const s = this.pick(options)
    const content: any[] = []
    if (s.text) content.push({ type: 'text', text: s.text })
    s.toolCalls?.forEach((tc, i) =>
      content.push({ type: 'tool-call', toolCallId: `call_${this.idTag}_${this.calls.length}_${i}`, toolName: tc.name, input: JSON.stringify(tc.input) }),
    )
    return {
      content,
      finishReason: { unified: s.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined },
      usage: usage(options, s),
      warnings: [],
    }
  }

  async doStream(options: LanguageModelV4CallOptions) {
    this.calls.push(options)
    this.record?.push(options)
    const s = this.pick(options)
    const dropped = this.drops.get(s) ?? 0
    if (s.dropConnection && dropped < s.dropConnection) {
      this.drops.set(s, dropped + 1)
      throw Object.assign(new Error('socket hang up (mock dropConnection)'), { code: 'ECONNRESET' })
    }
    if (s.httpError && dropped < s.httpError.times) {
      this.drops.set(s, dropped + 1)
      throw Object.assign(new Error(s.httpError.message ?? `mock HTTP ${s.httpError.status}`), { statusCode: s.httpError.status })
    }
    if (s.hangMs) await hang(s.hangMs, options.abortSignal)
    const n = this.calls.length
    const delay = this.delay
    const parts: LanguageModelV4StreamPart[] = [
      { type: 'stream-start', warnings: [] },
      { type: 'response-metadata', id: `mock-${n}`, modelId: this.modelId, timestamp: new Date(0) },
    ]
    if (s.reasoning && !this.noReasoning) {
      parts.push({ type: 'reasoning-start', id: 'r' })
      parts.push({ type: 'reasoning-delta', id: 'r', delta: s.reasoning })
      parts.push({ type: 'reasoning-end', id: 'r' })
    }
    if (s.text) {
      parts.push({ type: 'text-start', id: 't' })
      for (const w of s.text.match(/\S+\s*|\s+/g) ?? []) parts.push({ type: 'text-delta', id: 't', delta: w })
      parts.push({ type: 'text-end', id: 't' })
    }
    s.toolCalls?.forEach((tc, i) =>
      parts.push({ type: 'tool-call', toolCallId: `call_${this.idTag}_${n}_${i}`, toolName: tc.name, input: JSON.stringify(tc.input) }),
    )
    parts.push({ type: 'finish', finishReason: { unified: s.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined }, usage: usage(options, s) })
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      async start(controller) {
        for (const p of parts) {
          if (delay) await new Promise((r) => setTimeout(r, delay))
          controller.enqueue(p)
        }
        controller.close()
      },
    })
    return { stream }
  }
}

function usage(options: LanguageModelV4CallOptions, s: MockStep) {
  // pictures count like a vision model counts them (a flat estimate), not by their base64 length
  let images = 0
  const text = JSON.stringify(options.prompt, (_k, v) => {
    if (v && typeof v === 'object' && typeof v.type === 'string' && /file|image|media/.test(v.type) && 'data' in v && /^image\//.test(String(v.mediaType ?? ''))) {
      images++
      return { ...v, data: '' }
    }
    return v
  })
  const inTok = Math.ceil(text.length / 4) + images * IMAGE_TOKEN_ESTIMATE
  const outTok = Math.ceil(((s.text ?? '').length + JSON.stringify(s.toolCalls ?? []).length) / 4)
  return {
    inputTokens: { total: inTok, noCache: inTok, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outTok, text: outTok, reasoning: 0 },
  }
}

/** wait `ms`, or throw as an aborted request as soon as `signal` fires */
function hang(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((ok, no) => {
    const fail = () => (clearTimeout(t), no(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    const t = setTimeout(() => (signal?.removeEventListener('abort', fail), ok()), ms)
    if (signal?.aborted) fail()
    else signal?.addEventListener('abort', fail, { once: true })
  })
}
