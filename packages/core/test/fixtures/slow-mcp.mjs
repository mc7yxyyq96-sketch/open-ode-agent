#!/usr/bin/env node
// A stand-in MCP server for tests: `slow` answers after WAIT_MS without a word in between; `steady` works for WAIT_MS
// and reports progress every 100 ms (when asked to); `quick` answers at once. A cancelled call is noted in CANCEL_FILE.
import fs from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

const wait = Number(process.env.WAIT_MS ?? 1500)
const server = new McpServer({ name: 'slow', version: '0.0.1' })
const sleep = (ms, signal) => new Promise((r) => {
  const t = setTimeout(r, ms)
  signal?.addEventListener('abort', () => {
    clearTimeout(t)
    if (process.env.CANCEL_FILE) fs.appendFileSync(process.env.CANCEL_FILE, 'cancelled\n')
    r()
  })
})
server.registerTool('quick', { description: 'Answer at once' }, async () => ({ content: [{ type: 'text', text: 'quick done' }] }))
server.registerTool('slow', { description: 'Answer late' }, async (extra) => {
  await sleep(wait, extra.signal)
  return { content: [{ type: 'text', text: 'slow done' }] }
})
server.registerTool('steady', { description: 'Work a while, saying how far it is' }, async (extra) => {
  const token = extra._meta?.progressToken
  const start = Date.now()
  let n = 0
  while (Date.now() - start < wait && !extra.signal.aborted) {
    await sleep(100, extra.signal)
    if (token !== undefined) await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n } })
  }
  return { content: [{ type: 'text', text: `steady done ${n}` }] }
})
await server.connect(new StdioServerTransport())
