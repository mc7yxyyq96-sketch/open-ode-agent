// Disposable child process, started with an empty temporary home. Exit right
// after the first local worker succeeds, without unwinding or closing SQLite.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createApp } from '../../src/app.ts'

const home = process.argv[2]
assert(path.isAbsolute(home) && !fs.readdirSync(home).length)
const cwd = path.join(home, 'order')
fs.mkdirSync(cwd)
fs.writeFileSync(path.join(cwd, 'order.txt'), 'Ship 40 enclosures.')
const call = (name, input) => ({ toolCalls: [{ name, input }] })
const model = {
  turns: [],
  byPrompt: [
    { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [
      { kind: 'file', description: 'Read quantity', prompt: 'Check the order quantity.' },
    ] })] },
    { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: 'Ready', tasks: [] })] },
    { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', {
      title: 'Checked quantity', summary: 'Order checked', name: 'Result', format: 'none', sections: [],
    })] },
  ],
  subagents: [
    { match: '[Work review]', steps: [{ text: '[VERIFIED] order.txt checked.' }] },
    { match: 'Check the order quantity.', steps: [
      call('Read', { file_path: 'order.txt' }), { text: 'Read order.txt' },
    ] },
  ],
}
fs.writeFileSync(path.join(home, 'model.json'), JSON.stringify(model))
const server = createApp({
  home, token: 'test', skillDirs: [], usageLog: false, rulesWatchMs: 0,
  env: { ODE_MOCK_SCRIPT: path.join(home, 'model.json') },
})
const post = async (url, payload) => {
  const r = await server.app.request(url, {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  assert(r.ok, r.statusText)
  return r.json()
}
const { meta: { id } } = await post('/api/sessions', { provider: 'mock', cwd, mode: 'default' })
setTimeout(() => process.exit(1), 12000)
const live = server.live.get(id)
live.listeners.add(e => {
  if (e.type !== 'split.task' || e.task.status !== 'done') return
  const p = server.store.get(id).meta.workCheckpoint
  fs.writeFileSync(path.join(home, 'cut.json'), JSON.stringify({ id, workId: p.workId, completed: p.completed, total: p.total }))
  process.exit(73)
})
await post('/api/sessions/' + id + '/messages', { team: 'work', workLong: true, text: 'Check order.txt for the number of enclosures.' })
