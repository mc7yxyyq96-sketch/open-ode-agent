import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import { isLocalEndpoint, maskCallOptions, Redactor, withRedaction } from '../src/enterprise'

const r = (o: ConstructorParameters<typeof Redactor>[0] = {}) => new Redactor({ secrets: () => [], ...o })

describe('Redactor.mask / unmask', () => {
  it('replaces each kind with a stable placeholder and restores it', () => {
    const red = r({ internalDomains: ['corp.example'], terms: ['Acme Bank', '星河科技'] })
    const text = [
      'key sk-proj-abcdefghijklmnopqrstuvwxyz0123',
      'password: hunter2hunter',
      '密码：Pa55word!',
      'mail ops.lead@acme-bank.example',
      'phone 13812345678 and +44 20 7946 0958 and 010-62345678',
      'server 10.20.30.40 and fd12:3456:789a::1',
      'host git.build.corp.example and db01.internal',
      'customer Acme Bank / acme bank / 星河科技',
    ].join('\n')
    const masked = red.mask(text)
    for (const leak of ['sk-proj-', 'hunter2hunter', 'Pa55word', 'ops.lead@', '13812345678', '7946', '62345678', '10.20.30.40', 'fd12:', 'git.build.corp.example', 'db01.internal', 'Acme Bank', 'acme bank', '星河科技'])
      expect(masked).not.toContain(leak)
    expect(masked).toContain('<SECRET_1>')
    expect(masked).toMatch(/<EMAIL_1>/)
    expect(masked).toMatch(/<PHONE_\d>/)
    expect(masked).toMatch(/<IP_1>/)
    expect(masked).toMatch(/<HOST_\d>/)
    expect(masked).toMatch(/<TERM_\d>/)
    expect(red.unmask(masked)).toBe(text)
    // stable: the same value gets the same placeholder in a later request
    expect(red.mask('again 10.20.30.40')).toBe('again <IP_1>')
    expect(red.stats().ip).toBe(2)
  })

  it('keeps ordinary text, loopback, public hosts and versions apart from what is configured', () => {
    const red = r()
    const text = 'see https://github.com/org/repo, run on 127.0.0.1:3000 and ::1, call getToken(), time 12:30:45, std::string'
    expect(red.mask(text)).toBe(text)
  })

  it('labelled values: keeps the label, hides the value; key prefixes stay readable', () => {
    const red = r()
    expect(red.mask('Authorization: Bearer abcdefghijklmnop1234')).toBe('Authorization: Bearer <SECRET_1>')
    expect(red.mask('DB_PASSWORD=correcthorsebattery')).toBe('DB_PASSWORD=<SECRET_2>')
    expect(red.mask('token is <SECRET_1>')).toBe('token is <SECRET_1>') // a placeholder is not masked again
  })

  it('exact registered secrets are hidden wherever they appear', () => {
    const red = new Redactor({ secrets: () => ['my-very-own-key-123'] })
    expect(red.mask('x my-very-own-key-123 y')).toBe('x <SECRET_1> y')
  })

  it('only the configured kinds are replaced', () => {
    const red = r({ kinds: ['email'] })
    expect(red.mask('a@b.example 10.1.1.1')).toBe('<EMAIL_1> 10.1.1.1')
  })

  it('unknown placeholders stay; JSON restore escapes values', () => {
    const red = r({ terms: ['He said "hi"'] })
    const m = red.mask('He said "hi" ok')
    expect(m).toBe('<TERM_1> ok')
    expect(red.unmask('<TERM_9> <TERM_1>')).toBe('<TERM_9> He said "hi"')
    expect(red.unmaskJson(JSON.stringify({ q: '<TERM_1>', n: 1 }))).toBe(JSON.stringify({ q: 'He said "hi"', n: 1 }))
    expect(red.unmask('"<TERM_1>"', true)).toBe('"He said \\"hi\\""')
  })

  it('streaming restore holds back a placeholder split across chunks', () => {
    const red = r()
    red.mask('mail a.b@c.example')
    const s = red.stream()
    const out = ['send to <EM', 'AIL_', '1> now <', 'b>'].map((d) => s.push(d)).join('') + s.flush()
    expect(out).toBe('send to a.b@c.example now <b>')
  })

  it('clear() forgets the mapping', () => {
    const red = r()
    const m = red.mask('10.0.0.8')
    red.clear()
    expect(red.unmask(m)).toBe(m)
  })
})

describe('maskCallOptions', () => {
  it('masks message text, tool inputs and results, tool descriptions; leaves ids, roles and file data', () => {
    const red = r()
    const params: LanguageModelV4CallOptions = {
      prompt: [
        { role: 'system', content: 'You help ops@corp.example' },
        { role: 'user', content: [{ type: 'text', text: 'ping 10.1.2.3' }, { type: 'file', data: { type: 'data', data: 'aGVsbG8=' }, mediaType: 'image/png' }, { type: 'file', data: { type: 'text', text: 'doc mentions 10.1.2.3' }, mediaType: 'text/plain' }] },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call_10.1.2.3', toolName: 'Bash', input: { command: 'ping 10.1.2.3' } }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call_10.1.2.3', toolName: 'Bash', output: { type: 'text', value: 'reply from 10.1.2.3' } }] },
      ],
      tools: [{ type: 'function', name: 'Bash', description: 'runs on 10.1.2.3', inputSchema: { type: 'object' } }],
    }
    const out = maskCallOptions(red, params)
    const s = JSON.stringify(out)
    expect(s.replace(/call_10\.1\.2\.3/g, '')).not.toContain('10.1.2.3') // only the ids keep it
    expect(s).not.toContain('ops@corp.example')
    expect((out.prompt[2] as any).content[0].toolCallId).toBe('call_10.1.2.3')
    expect((out.prompt[1] as any).content[1].data).toEqual({ type: 'data', data: 'aGVsbG8=' })
    expect((out.prompt[1] as any).content[2].data.text).toBe('doc mentions <IP_1>')
    expect((out.prompt[2] as any).content[0].input.command).toBe('ping <IP_1>')
    expect((out.prompt[3] as any).content[0].output.value).toBe('reply from <IP_1>')
    expect((out.tools![0] as any).description).toBe('runs on <IP_1>')
  })
})

function fakeModel(capture: LanguageModelV4CallOptions[], parts: LanguageModelV4StreamPart[]): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake-1',
    supportedUrls: {},
    async doGenerate(o) {
      capture.push(o)
      return {
        content: [
          { type: 'text', text: 'host is <IP_1>' },
          { type: 'tool-call', toolCallId: 't1', toolName: 'Bash', input: JSON.stringify({ command: 'ssh <IP_1>' }) },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
        warnings: [],
      } as any
    },
    async doStream(o) {
      capture.push(o)
      return {
        stream: new ReadableStream({
          start(c) {
            for (const p of parts) c.enqueue(p)
            c.close()
          },
        }),
      }
    },
  }
}

const drain = async (s: ReadableStream<LanguageModelV4StreamPart>) => {
  const out: LanguageModelV4StreamPart[] = []
  const rd = s.getReader()
  for (;;) {
    const { done, value } = await rd.read()
    if (done) return out
    out.push(value)
  }
}

describe('withRedaction (model middleware)', () => {
  const prompt: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'connect to 10.9.9.9 as ops@corp.example' }] }] }

  it('generate: the model sees placeholders; text and tool-call input come back restored', async () => {
    const seen: LanguageModelV4CallOptions[] = []
    const red = r()
    const m = withRedaction(fakeModel(seen, []), red)
    const res = await m.doGenerate(prompt)
    expect(JSON.stringify(seen[0]!.prompt)).not.toContain('10.9.9.9')
    expect(JSON.stringify(seen[0]!.prompt)).toContain('<IP_1>')
    expect(res.content[0]).toMatchObject({ type: 'text', text: 'host is 10.9.9.9' })
    expect(JSON.parse((res.content[1] as any).input)).toEqual({ command: 'ssh 10.9.9.9' })
  })

  it('stream: deltas split inside a placeholder, reasoning and tool calls are restored', async () => {
    const seen: LanguageModelV4CallOptions[] = []
    const red = r()
    const parts: LanguageModelV4StreamPart[] = [
      { type: 'stream-start', warnings: [] },
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', delta: 'user wants <EMA' },
      { type: 'reasoning-delta', id: 'r', delta: 'IL_1>' },
      { type: 'reasoning-end', id: 'r' },
      { type: 'text-start', id: 'a' },
      { type: 'text-delta', id: 'a', delta: 'Connecting to <I' },
      { type: 'text-delta', id: 'a', delta: 'P_1> now' },
      { type: 'text-end', id: 'a' },
      { type: 'tool-input-start', id: 't', toolName: 'Bash' },
      { type: 'tool-input-delta', id: 't', delta: '{"command":"ssh <IP' },
      { type: 'tool-input-delta', id: 't', delta: '_1>"}' },
      { type: 'tool-input-end', id: 't' },
      { type: 'tool-call', toolCallId: 't', toolName: 'Bash', input: '{"command":"ssh <IP_1>"}' },
      { type: 'finish', usage: {} as any, finishReason: { unified: 'stop', raw: 'stop' } },
    ]
    const m = withRedaction(fakeModel(seen, parts), red)
    const { stream } = await m.doStream(prompt)
    const out = await drain(stream)
    const text = out.filter((p) => p.type === 'text-delta').map((p: any) => p.delta).join('')
    const reasoning = out.filter((p) => p.type === 'reasoning-delta').map((p: any) => p.delta).join('')
    const input = out.filter((p) => p.type === 'tool-input-delta').map((p: any) => p.delta).join('')
    expect(text).toBe('Connecting to 10.9.9.9 now')
    expect(reasoning).toBe('user wants ops@corp.example')
    expect(JSON.parse(input)).toEqual({ command: 'ssh 10.9.9.9' })
    expect(JSON.parse((out.find((p) => p.type === 'tool-call') as any).input)).toEqual({ command: 'ssh 10.9.9.9' })
    // every end part still comes after its last delta
    const ia = out.findIndex((p) => p.type === 'text-end')
    expect(out.slice(ia + 1).some((p) => p.type === 'text-delta')).toBe(false)
    expect(JSON.stringify(seen[0]!.prompt)).not.toContain('ops@corp.example')
  })

  it('no redactor: the model is returned as is', () => {
    const m = fakeModel([], [])
    expect(withRedaction(m, undefined)).toBe(m)
  })

  it('knows local endpoints', () => {
    expect(isLocalEndpoint('http://127.0.0.1:11434/v1')).toBe(true)
    expect(isLocalEndpoint('http://10.0.0.5:8000/v1')).toBe(true)
    expect(isLocalEndpoint('https://api.model.example/v1')).toBe(false)
    expect(isLocalEndpoint(undefined)).toBe(false)
  })
})
