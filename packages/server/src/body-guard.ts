/** BL-303: a JSON body of `null`, a number, a string or `true` (valid JSON, but not an object) used to crash every route that reads `b.field` (HTTP 500). Routes see `{}` instead. */
import type { MiddlewareHandler } from 'hono'

export const bodyGuard: MiddlewareHandler = async (c, next) => {
  const m = c.req.method
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next()
  const req = c.req as unknown as { json: () => Promise<unknown> }
  const json = req.json.bind(req)
  req.json = async () => {
    const v = await json()
    return typeof v === 'object' && v !== null ? v : {}
  }
  return next()
}
