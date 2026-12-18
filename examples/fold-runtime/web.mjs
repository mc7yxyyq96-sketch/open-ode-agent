import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
const mime = { 'index.html': 'text/html', 'style.css': 'text/css', 'app.js': 'text/javascript' }
createServer((req, res) => {
  if (req.url === '/health') {
    res.setHeader('X-OpenOde-Ready', process.env.OPENODE_READY_TOKEN)
    return res.end('ok')
  }
  const path = req.url === '/' ? 'index.html' : req.url.slice(1)
  if (!Object.hasOwn(mime, path)) return res.writeHead(404).end()
  let text = readFileSync(path, 'utf8')
  if (path === 'index.html') text = text.replace('<body>', '<body data-live="1">')
  res.setHeader('Content-Type', mime[path] + '; charset=utf-8')
  res.end(text)
}).listen(Number(process.env.PORT), process.env.HOST)
