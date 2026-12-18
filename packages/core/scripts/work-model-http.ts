/** A deterministic protocol fixture. Only binds ephemeral loopback ports. No inference. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { runWorkCheck, workRoles, type WorkRole } from './work-model-check'

type RequestBody = {
  model: string
  stream: boolean
  stream_options?: { include_usage?: boolean }
  tools: { function: { name: string } }[]
  messages: { role: string; content: string }[]
}
const tool = (name: string, input: object) => ({ name, input })
const summary = 'The total is 404.75 CNY, excluding tax. The largest single invoice is 225.25 CNY.'

function answer(role: WorkRole, body: RequestBody, single: boolean) {
  const tools = body.tools.map(t => t.function.name)
  const input = body.messages.findLast(m => m.role === 'user')!.content
  const result = body.messages.findLast(m => m.role === 'tool')?.content
  if (role === 'main') {
    assert.equal(tools.length, 1)
    const payload = JSON.parse(input)
    assert.equal(payload.phase, tools[0])
    if (payload.phase === 'PlanWork') return tool('PlanWork', { tasks: [
      { kind: 'file', description: 'Read terms', prompt: 'Read notes.txt and return the tax basis.' },
      { kind: 'table', description: 'Sum invoices', prompt: 'Sum the amount column in invoices.csv.' },
    ] })
    assert(input.includes('404.75') && input.includes('CNY, excluding tax'))
    if (single && payload.phase === 'ReviewWork') return tool('ReviewWork', { decision: 'Ready to review.', tasks: [] })
    if (payload.phase === 'ReviewWork') return tool('ReviewWork', {
      decision: 'Check the largest single invoice.',
      tasks: [{ kind: 'table', description: 'Maximum', prompt: 'Calculate max(amount) in invoices.csv.', from: [1, 2] }],
    })
    assert(payload.phase === 'DeliverWork' && input.includes('verified by reviewer'))
    return tool('DeliverWork', { title: 'Invoice check', name: 'InvoiceReport', summary: single ? summary.split('. ')[0] : summary, sections: [], format: 'both' })
  }
  if (role === 'verifier') {
    assert(input.includes('[Work review]') && (single || input.includes('225.25')) && input.includes('404.75'))
    return 'Amounts verified by reviewer.'
  }
  if (role === 'analyst' && tools.includes('Read')) {
    if (!result) return tool('Read', { file_path: 'notes.txt' })
    assert(result.includes('CNY, excluding tax'))
    return 'CNY, excluding tax.'
  }
  assert(tools.includes('AnalyzeTable'))
  const max = role === 'challenger'
  if (max) assert(input.includes('CNY, excluding tax') && input.includes('404.75'))
  if (!result) return tool('AnalyzeTable', { file_path: 'invoices.csv', operation: max ? 'max' : 'sum', value: 'amount' })
  const value = JSON.parse(result).values[0][0]
  assert.equal(value, max ? 225.25 : 404.75)
  return String(value)
}

function respond(res: ServerResponse, role: WorkRole, body: RequestBody, options: FixtureOptions) {
  const reply = answer(role, body, !!options.single)
  const id = randomUUID()
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (payload: object) => res.write('data: ' + JSON.stringify({
    object: 'chat.completion.chunk', created: 0, id, model: body.model, ...payload,
  }) + '\n\n')
  const part = (delta: object, finish: string | null = null) => chunk({ choices: [{ index: 0, delta, finish_reason: finish }] })
  part({ role: 'assistant' })
  if (typeof reply === 'string') {
    part({ content: reply })
    part({}, 'stop')
  } else {
    const args = JSON.stringify(reply.input)
    part({ tool_calls: [{ id: 'call_' + id, index: 0, type: 'function', function: { name: reply.name, arguments: args.slice(0, 6) } }] })
    part({ tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] })
    part({}, 'tool_calls')
  }
  const n = workRoles.indexOf(role) + 1
  if (options.noUsage !== role) chunk({ choices: [], usage: { prompt_tokens: 100 * n, completion_tokens: 10 * n, total_tokens: 110 * n } })
  res.end('data: [DONE]\n\n')
}

type FixtureOptions = { reject?: WorkRole; noUsage?: WorkRole; sameModel?: boolean; sharedURL?: boolean; single?: boolean }
export async function replayWork(options: FixtureOptions = {}) {
  const servers: Server[] = []
  const env: Record<string, string> = {}
  const visits = { main: 0, analyst: 0, challenger: 0, verifier: 0 }
  const models = Object.fromEntries(workRoles.map(r => [r, options.sameModel ? 'same-model' : 'fixture-' + r]))
  const invalid: string[] = []
  try {
    for (const endpoint of workRoles) {
      if (options.single && endpoint !== 'main') continue
      const prefix = endpoint === 'main' ? 'ODE_WORK_' : 'ODE_WORK_' + endpoint.toUpperCase() + '_'
      env[prefix + 'MODEL'] = models[endpoint]
      if (options.sharedURL && endpoint !== 'main') continue
      const key = 'fixture-' + randomUUID()
      const server = createServer(async (req, res) => {
        try {
          assert.equal(req.method, 'POST')
          assert.equal(req.url, '/v1/chat/completions')
          assert.equal(req.headers.authorization, 'Bearer ' + key)
          let text = ''
          for await (const part of req) text += part
          const body: RequestBody = JSON.parse(text)
          const route = options.sharedURL ? workRoles.find(r => models[r] === body.model) : endpoint
          assert(route && body.model === models[route] && body.stream && body.stream_options?.include_usage)
          const role = options.single && !body.tools.some(t => t.function.name.endsWith('Work'))
            ? body.messages.some(m => m.role === 'user' && m.content.includes('[Work review]')) ? 'verifier' : 'analyst' : route
          visits[role]++
          if (role === options.reject) {
            res.writeHead(401, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { type: 'unauthorized', message: 'fixture-sensitive-text ' + key } }))
            return
          }
          respond(res, role, body, options)
        } catch {
          invalid.push(endpoint)
          res.writeHead(400)
          res.end()
        }
      })
      servers.push(server)
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const addr = server.address()
      assert(addr && typeof addr !== 'string')
      env[prefix + 'API_KEY'] = key
      env[prefix + 'BASE_URL'] = 'http://127.0.0.1:' + addr.port + '/v1'
    }
    const result = await runWorkCheck(env)
    assert.deepEqual(invalid, [])
    if (!options.reject) assert.deepEqual(visits, { main: 3, analyst: 4, challenger: options.single ? 0 : 2, verifier: 1 })
    return { kind: 'local-http-replay-no-inference', visits, result }
  } finally {
    await Promise.all(servers.map(s => new Promise<void>(resolve => {
      s.close(() => resolve())
      s.closeAllConnections()
    })))
  }
}
