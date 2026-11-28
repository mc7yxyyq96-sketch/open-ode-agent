// Security floors for packages that other packages pull in. `pnpm audit --prod` on 2026-11-21 reported 16 advisories
// (4 high) in hono, @hono/node-server and undici. This reads the lockfile: nothing may resolve below the first fixed
// version again.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const lock = read('pnpm-lock.yaml')
const packagesSection = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'))

/** every version of `name` the lockfile resolves */
function versions(name: string): string[] {
  const out = new Set<string>()
  for (const m of packagesSection.matchAll(/^ {2}'?((?:@[^/@'\s]+\/)?[^@'\s]+)@([^'(:\s]+)/gm)) if (m[1] === name) out.add(m[2]!)
  return [...out].sort()
}
const num = (v: string) => v.split('.').map((x) => Number.parseInt(x, 10))
const atLeast = (v: string, floor: string) => {
  const [a, b] = [num(v), num(floor)]
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return true
}

describe('security floors in pnpm-lock.yaml', () => {
  it('hono ≥ 4.13.16 and @hono/node-server ≥ 2.1.6 everywhere (also the copy the MCP SDK uses)', () => {
    expect(versions('hono').length).toBeGreaterThan(0)
    for (const v of versions('hono')) expect(atLeast(v, '4.13.16'), `hono ${v}`).toBe(true)
    expect(versions('@hono/node-server').length).toBeGreaterThan(0)
    for (const v of versions('@hono/node-server')) expect(atLeast(v, '2.1.6'), `@hono/node-server ${v}`).toBe(true)
  })

  it('undici 8.x ≥ 8.12.2 (the 6.x and 7.x lines other packages use were not in the advisories)', () => {
    const v8 = versions('undici').filter((v) => v.startsWith('8.'))
    expect(v8.length).toBeGreaterThan(0)
    for (const v of v8) expect(atLeast(v, '8.12.2'), `undici ${v}`).toBe(true)
  })

  it('the server pins exact hono versions at or above the floors', () => {
    const deps = JSON.parse(read('packages/server/package.json')).dependencies
    expect(deps.hono).toMatch(/^\d+\.\d+\.\d+$/)
    expect(deps['@hono/node-server']).toMatch(/^\d+\.\d+\.\d+$/)
    expect(atLeast(deps.hono, '4.13.16')).toBe(true)
    expect(atLeast(deps['@hono/node-server'], '2.1.6')).toBe(true)
  })
})
