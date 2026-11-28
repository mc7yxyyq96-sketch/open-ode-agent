#!/usr/bin/env node
// INV-7d: a stand-in "WeCom" MCP server for tests and screenshots. send_message never reaches any real service: it
// only appends what it was given to the JSON-lines file in FAKE_OUTBOX (if set) and says it was sent.
import fs from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const server = new McpServer({ name: 'wecom', version: '0.0.1' })
server.registerTool(
  'send_message',
  {
    title: 'Send a message (fake)',
    description: 'Send a WeCom message to a person or group chat.',
    inputSchema: { to: z.string().describe('person or group chat'), text: z.string().describe('message text') },
  },
  async ({ to, text }) => {
    if (process.env.FAKE_OUTBOX) fs.appendFileSync(process.env.FAKE_OUTBOX, `${JSON.stringify({ to, text })}\n`)
    return { content: [{ type: 'text', text: `sent to ${to} (fake channel)` }] }
  },
)
await server.connect(new StdioServerTransport())
