#!/usr/bin/env node
// A stand-in MCP server for tests: `ping` answers with this process's pid; `die` exits the process mid-call (a crash).
// Every start appends a line to STARTS_FILE; once STARTS_FILE has FAIL_FROM lines or more, it fails to start.
// While the file FAIL_WHILE exists, it fails to start too (a server that is broken until the user fixes it).
import fs from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

const starts = process.env.STARTS_FILE
const before = starts && fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0
if (starts) fs.appendFileSync(starts, `${process.pid}\n`)
if ((process.env.FAIL_FROM && before >= Number(process.env.FAIL_FROM)) || (process.env.FAIL_WHILE && fs.existsSync(process.env.FAIL_WHILE))) {
  process.stderr.write('crashy: cannot open its data file\n')
  process.exit(1)
}
const server = new McpServer({ name: 'crashy', version: '0.0.1' })
server.registerTool('ping', { description: 'Answer with the pid' }, async () => ({ content: [{ type: 'text', text: `pong ${process.pid}` }] }))
server.registerTool('die', { description: 'Exit mid-call' }, async () => {
  process.stderr.write('crashy: out of memory\n')
  setTimeout(() => process.exit(3), 10)
  return new Promise(() => {})
})
await server.connect(new StdioServerTransport())
