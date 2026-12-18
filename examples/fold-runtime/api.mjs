import { createServer } from 'node:http'
createServer((req, res) => {
  if (req.url === '/health') {
    res.setHeader('X-OpenOde-Ready', process.env.OPENODE_READY_TOKEN)
    return res.end('ok')
  }
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/api/line') return res.end(JSON.stringify({ service: '山线铁路 · 余票 26' }))
  const args = /^\/api\/quote\/(single|return)\/([1-6])$/.exec(req.url)
  if (!args) return res.writeHead(404).end('{}')
  res.end(JSON.stringify({ yuan: (args[1] === 'return' ? 216 : 120) * Number(args[2]) }))
}).listen(Number(process.env.PORT), process.env.HOST)
