// Reported from 0.3.7-rc.4: two long chats (1,483 and 605 messages) showed 「模型停止响应」 for every message, and
// sending again changed nothing. "The model stopped responding" is a model call that sent nothing for
// `headerTimeoutMs` (or went quiet for `chunkTimeoutMs`). A retry sends the same request, so a chat the model cannot
// start answering in time never answers again. After two such timeouts in a row the earlier part of a long chat is
// compacted and the step is sent once more.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createModel, createSession, type AgentEvent, type StreamSettings } from '../src'

interface Plan {
  /** a chat request whose messages are longer than this many characters is never answered (the model is too slow for it) */
  hangOver?: number
  /** chat requests after this many answers are never answered, whatever their size (the model is down) */
  hangAfter?: number
  /** the compaction summary request: answered, never answered, or refused */
  summary?: 'ok' | 'hang' | 'error'
}

/** a local OpenAI-compatible endpoint that can be too slow for a long chat */
async function fakeServer(plan: Plan) {
  let answered = 0
  const chats: number[] = [] // size of each chat request, in characters
  const summaries: number[] = []
  const hanging = new Set<http.ServerResponse>()
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      const text = JSON.stringify(body.messages ?? [])
      const sse = (id: string, content: string) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
        chunk({ role: 'assistant', content })
        chunk({}, 'stop')
        res.end('data: [DONE]\n\n')
      }
      if (text.includes('You are compacting')) {
        summaries.push(text.length)
        if (plan.summary === 'hang') return void hanging.add(res)
        if (plan.summary === 'error') {
          res.writeHead(500, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ error: { message: 'upstream exploded', type: 'server_error' } }))
        }
        return sse('s', 'Summary: the user sent two long notes about apples.')
      }
      chats.push(text.length)
      if ((plan.hangOver !== undefined && text.length > plan.hangOver) || (plan.hangAfter !== undefined && answered >= plan.hangAfter)) return void hanging.add(res)
      sse('c', `Answer ${++answered}.`)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const close = () => new Promise<void>((r) => {
    for (const h of hanging) h.destroy()
    server.closeAllConnections?.()
    server.close(() => r())
  })
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, chats, summaries, close }
}

const open: Array<{ close: () => Promise<void> }> = []
afterEach(async () => { while (open.length) await open.pop()!.close() })
// 150 ms stand in for the 90 s / 120 s a real call gets
const fast: StreamSettings = { baseDelayMs: 5, maxDelayMs: 20, headerTimeoutMs: 150, chunkTimeoutMs: 150, resumeTries: 0 }
const of = <T extends AgentEvent['type']>(events: AgentEvent[], t: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === t)
/** about 5,000 tokens by the session's own estimate (4 characters a token) */
const LONG = (word: string) => `${word} ${'apple pie '.repeat(2_000)}`

async function chat(plan: Plan, sends: string[], compaction: { auto?: boolean; contextWindow?: number } = {}) {
  const srv = await fakeServer(plan)
  open.push(srv)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-slow-chat-'))
  const { model } = createModel({ provider: 'deepseek', model: 'deepseek-flash', baseURL: srv.url, env: { DEEPSEEK_API_KEY: 'test' } })
  // a 20,000-token model: this chat would be compacted anyway at 15,000, so 10,000 tokens is a long chat for it
  const s = createSession({ model, cwd: dir, skillDirs: [], stream: fast, systemPrompt: 'x', compaction: { contextWindow: 20_000, ...compaction } })
  let events: AgentEvent[] = []
  for (const text of sends) {
    events = []
    for await (const e of s.send(text)) events.push(e)
  }
  return { events, srv, s }
}

describe('a long chat the model does not start answering in time', () => {
  it('is compacted after two timeouts in a row and then answered: the chat is not stuck', async () => {
    // the first long message is answered; with the second the request is too long for this model to answer in time
    const { events, srv } = await chat({ hangOver: 30_000 }, [LONG('first'), LONG('second')])
    expect(of(events, 'error')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(of(events, 'message.done').map((e) => e.text)).toEqual(['Answer 2.'])
    // two requests timed out, the chat was compacted once, the third request (summary + the new message) was answered
    expect(of(events, 'stream.retry').map((e) => [e.kind, e.attempt])).toEqual([['timeout', 1]])
    expect(of(events, 'context.compacting')).toEqual([{ type: 'context.compacting', reason: 'auto', tokens: expect.any(Number), cause: 'slow' }])
    expect(of(events, 'context.compacted')).toHaveLength(1)
    expect(of(events, 'stream.recovered')).toHaveLength(1)
    expect(srv.summaries).toHaveLength(1)
    expect(srv.chats).toHaveLength(4)
    expect(srv.chats[1]).toBeGreaterThan(30_000)
    expect(srv.chats[2]).toBe(srv.chats[1]) // the retry was the same request
    expect(srv.chats[3]).toBeLessThan(30_000) // what was sent after compacting fits
  })

  it('a short chat is left alone: there a timeout is not about its length', async () => {
    const { events, srv, s } = await chat({ hangAfter: 1 }, ['hello', 'are you there?'])
    expect(of(events, 'context.compacting')).toEqual([])
    expect(srv.summaries).toEqual([])
    expect(of(events, 'stream.retry')).toHaveLength(4)
    expect(of(events, 'error').map((e) => e.message)).toEqual(['No response from the model after 0s (gave up after 4 retries)'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
    expect(s.contextUsage().tokens).toBeLessThan(1_000)
  })

  it('when the model does not answer the summary request either, nothing is compacted and the chat stays as it was', async () => {
    const { events, srv } = await chat({ hangOver: 30_000, summary: 'hang' }, [LONG('first'), LONG('second')])
    // asked once, gave up on it after the same wait as a chat request; not asked again
    expect(srv.summaries).toHaveLength(1)
    expect(of(events, 'context.compacted')).toEqual([])
    expect(of(events, 'context.compact_failed').map((e) => e.message)).toEqual(['No response from the model after 0s'])
    expect(of(events, 'error').map((e) => e.message)).toEqual(['No response from the model after 0s (gave up after 4 retries)'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
    // every chat request still carried the whole chat
    expect(srv.chats.slice(1).every((n) => n > 30_000)).toBe(true)
  })

  it('a refused summary request does not fall back to a rough summary: an outage must not cost the chat its history', async () => {
    const { events, srv } = await chat({ hangOver: 30_000, summary: 'error' }, [LONG('first'), LONG('second')])
    expect(of(events, 'context.compacted')).toEqual([])
    expect(of(events, 'context.compact_failed')).toHaveLength(1)
    expect(srv.chats.slice(1).every((n) => n > 30_000)).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('compacts once: a model that is down after that ends the turn as before, without a second summary', async () => {
    const { events, srv } = await chat({ hangAfter: 1 }, [LONG('first'), LONG('second')])
    expect(of(events, 'context.compacted')).toHaveLength(1)
    expect(srv.summaries).toHaveLength(1)
    expect(of(events, 'error').map((e) => e.message)).toEqual(['No response from the model after 0s (gave up after 4 retries)'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'error' })
  })

  it('with automatic compaction off the chat is not touched and the error says how to shorten it', async () => {
    const { events, srv } = await chat({ hangOver: 30_000 }, [LONG('first'), LONG('second')], { auto: false })
    expect(of(events, 'context.compacting')).toEqual([])
    expect(srv.summaries).toEqual([])
    expect(of(events, 'error').map((e) => e.message)).toEqual([
      'No response from the model after 0s (gave up after 4 retries). This chat is long, which can keep the model from answering in time, and automatic compaction is off: run /compact or start a new chat.',
    ])
  })
})
