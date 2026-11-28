#!/usr/bin/env node
// Tiny "inventory" MCP server used by tests and the phase 3 demo.
//   node server.mjs               -> stdio transport
//   node server.mjs --http 3999   -> streamable HTTP on http://127.0.0.1:3999/mcp
import http from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const PRODUCTS = [
  { sku: 'MUG-01', name: 'Ceramic mug', category: 'kitchen', price: 1200, stock: 3, reorderAt: 10 },
  { sku: 'TEE-02', name: 'Cotton T-shirt', category: 'apparel', price: 1900, stock: 42, reorderAt: 15 },
  { sku: 'CAP-03', name: 'Baseball cap', category: 'apparel', price: 1500, stock: 0, reorderAt: 5 },
  { sku: 'BTL-04', name: 'Steel bottle', category: 'kitchen', price: 2400, stock: 18, reorderAt: 8 },
  { sku: 'PEN-05', name: 'Gel pen (3-pack)', category: 'office', price: 450, stock: 6, reorderAt: 20 },
]

function buildServer() {
  const server = new McpServer({ name: 'inventory', version: '0.1.0' })
  server.registerTool(
    'list_products',
    {
      title: 'List products',
      description: 'List products in the shop catalog (sku, name, category, price in cents). Optionally filter by category.',
      inputSchema: { category: z.string().optional().describe('kitchen, apparel or office') },
      annotations: { readOnlyHint: true },
    },
    async ({ category }) => {
      const rows = PRODUCTS.filter((p) => !category || p.category === category).map(({ stock, reorderAt, ...p }) => p)
      return { content: [{ type: 'text', text: JSON.stringify(rows, null, 2) }] }
    },
  )
  server.registerTool(
    'get_stock',
    {
      title: 'Get stock level',
      description: 'Current stock and reorder threshold for one or more SKUs.',
      inputSchema: { skus: z.array(z.string()).min(1).describe('SKUs such as MUG-01') },
      annotations: { readOnlyHint: true },
    },
    async ({ skus }) => {
      const unknown = skus.filter((s) => !PRODUCTS.some((p) => p.sku === s))
      if (unknown.length) return { isError: true, content: [{ type: 'text', text: `Unknown SKU: ${unknown.join(', ')}` }] }
      const rows = skus.map((s) => {
        const p = PRODUCTS.find((x) => x.sku === s)
        return { sku: p.sku, stock: p.stock, reorderAt: p.reorderAt, low: p.stock < p.reorderAt }
      })
      return { content: [{ type: 'text', text: JSON.stringify(rows, null, 2) }] }
    },
  )
  return server
}

const i = process.argv.indexOf('--http')
if (i === -1) {
  await buildServer().connect(new StdioServerTransport())
} else {
  const port = Number(process.argv[i + 1] ?? 3999)
  // Stateless streamable HTTP: a fresh server + transport per request.
  const httpServer = http.createServer(async (req, res) => {
    if (!req.url?.startsWith('/mcp')) return res.writeHead(404).end()
    let body = ''
    for await (const c of req) body += c
    const server = buildServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      transport.close()
      server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
  })
  httpServer.listen(port, '127.0.0.1', () => {
    const addr = httpServer.address()
    console.log(JSON.stringify({ url: `http://127.0.0.1:${addr.port}/mcp` }))
  })
}
