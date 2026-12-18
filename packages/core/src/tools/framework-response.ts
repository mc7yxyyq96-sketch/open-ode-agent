import type { LiveAsset, LiveProject } from '../live-types'
import { checkBrowserText } from './work-browser'

// Display a service's own OpenAPI data without Swagger UI, its CDN assets,
// "try it out" forms, or automatic requests against the routes it lists.
function apiDocument(bytes: Buffer): LiveAsset | undefined {
  if (bytes.length > 1024 * 1024) return
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  checkBrowserText(source)
  const schema = JSON.parse(source)
  const escape = (s: unknown, limit = 140) => typeof s !== 'string' ? '' : s.slice(0, limit)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  if (!schema?.openapi || !schema.paths || typeof schema.paths !== 'object' || Array.isArray(schema.paths)) {
    const html = '<!doctype html><meta charset="utf-8"><title>FastAPI · GET /</title>' +
      '<style>body{margin:7%;font:16px system-ui;color:#32424d}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}</style>' +
      '<h1>FastAPI · GET /</h1><pre id="api-response">' + escape(JSON.stringify(schema, null, 2), 16384) + '</pre>'
    return { bytes: Buffer.from(html), mime: 'text/html' }
  }
  const title = escape(schema.info?.title) || 'FastAPI'
  const rows: string[] = []
  for (const [route, ops] of Object.entries(schema.paths)) {
    if (!route.startsWith('/') || !ops || typeof ops !== 'object') continue
    for (const [verb, operation] of Object.entries(ops)) {
      if (!/^(?:get|post|put|delete|patch|head|options|trace)$/.test(verb)) continue
      rows.push('<li><div><b>' + verb.toUpperCase() + '</b><code class="route">' + escape(route, 300) +
        '</code></div><p>' + escape(operation?.summary) + '</p></li>')
      if (rows.length > 500) return
    }
  }
  const page = '<!doctype html><html><meta charset="utf-8"><title>' + title + '</title><style>' +
    '*{box-sizing:border-box}body{font:15px/1.55 system-ui,sans-serif;margin:0 auto;padding:clamp(24px,6vw,72px);max-width:920px;color:#242d36;background:#f8f9f8;overflow-wrap:anywhere}' +
    'header,li,li div{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}header,li{justify-content:space-between}' +
    'header{color:#427b6b;letter-spacing:.04em}small,p{color:#576573}h1{font-size:clamp(24px,4vw,34px);line-height:1.25;margin:16px 0 28px}' +
    'ol{padding:0;list-style:none}li{padding:16px 0;border-top:1px solid #dfe4e2}b{background:#e2efe9;color:#1c6559;font-size:12px;padding:4px 10px;border-radius:6px}' +
    'code{font-size:15px}p{margin:0;font-size:14px}li div{min-width:0}footer{color:#576573;font-size:13px}</style>' +
    '<header>FastAPI　/　OpenAPI<small>' + escape(schema.info?.version) + '</small></header><h1 id="api-title">' + title +
    '</h1><ol>' + rows.join('') + '</ol><footer>接口清单 · 只读预览　/　' + rows.length + ' routes</footer></html>'
  return { mime: 'text/html', bytes: Buffer.from(page) }
}

const style = /^(?:text\/css|text\/javascript|application\/javascript|application\/ecmascript)$/
const media = /^(?:image\/(?:svg\+xml|png|jpeg|webp|gif|avif|x-icon|vnd\.microsoft\.icon)|font\/(?:woff2?|otf|ttf)|application\/font-woff)$/
const publicResource = /\.(?:css|m?js|png|jpe?g|webp|gif|svg|avif|ico|woff2?|otf|ttf)$/i

/** Only the initial document, built assets, and GET reads on the isolated
 * project are visible to the opaque frame. No visitor headers or origins. */
export async function frameworkResource(project: LiveProject, url: URL, type: string): Promise<LiveAsset | undefined> {
  if (!project.readStack || !project.stack?.framework || url.origin !== 'https://preview.invalid' ||
      url.username || url.password || url.hash || /%(?:25|2f|5c)/i.test(url.pathname)) return
  const page = type === 'Document'
  const name = decodeURIComponent(url.pathname.slice(1))
  const api = (type === 'Fetch' || type === 'XHR') && (name.startsWith('api/') || project.stack.framework === 'fastapi')
  if (page) {
    if (name || url.search) return
  } else {
    if (/[:\\?#%\p{Cc}\p{Cf}]/u.test(name) || name.split('/').some(part => !part || part.startsWith('.') ||
        /^(?:node_modules|@fs|@id|__nextjs_launch-editor|__open-in-editor|package\.json)$/i.test(part))) return
    if (!api && (!publicResource.test(name) || name.startsWith('api/'))) return
  }
  const asset = await project.readStack(url.pathname + url.search)
  if (!asset) return
  const mime = asset.mime.split(';')[0]!.trim().toLowerCase()
  if (page && project.stack.framework === 'fastapi' && mime === 'application/json') return apiDocument(asset.bytes)
  if (page ? mime !== 'text/html' : api ? !['application/json', 'text/plain'].includes(mime)
    : !(style.test(mime) || media.test(mime))) return
  return { bytes: asset.bytes, mime }
}
