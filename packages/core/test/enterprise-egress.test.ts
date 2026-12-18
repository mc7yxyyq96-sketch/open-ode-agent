import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertRemoteAllowed,
  EgressBlockedError,
  EgressPolicyMatcher,
  guardedLookup,
  guardFetch,
  hostsOfUrls,
  installEgressGuard,
  isLoopbackAddress,
  isPrivateAddress,
  onEgressBlocked,
  parseAllowEntry,
  uninstallEgressGuard,
  type EgressPolicy,
} from '../src/enterprise'

// documentation ranges (RFC 5737 / 3849): never routed, so a test can't reach the internet even if the guard failed
const PUBLIC_V4 = '203.0.113.7'
const PUBLIC_V4_B = '198.51.100.9'

const policy = (p: Partial<EgressPolicy> = {}): EgressPolicy => ({ mode: 'allowlist', allow: [], allowPrivateNetworks: true, allowModelHosts: true, ...p })

describe('address classes', () => {
  it('knows loopback and private ranges, IPv4 and IPv6', () => {
    for (const h of ['127.0.0.1', '127.8.9.10', '::1', 'localhost', 'app.localhost', '::ffff:127.0.0.1']) expect(isLoopbackAddress(h)).toBe(true)
    for (const h of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '169.254.1.1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1']) expect(isPrivateAddress(h)).toBe(true)
    for (const h of ['8.8.8.8', '172.32.0.1', '192.169.0.1', PUBLIC_V4, '2001:db8::1', 'example.com']) expect(isPrivateAddress(h)).toBe(false)
    expect(isLoopbackAddress('8.8.8.8')).toBe(false)
  })

  it('parses allowlist entries', () => {
    expect(parseAllowEntry('llm.corp.example')).toEqual({ kind: 'exact', host: 'llm.corp.example', port: undefined })
    expect(parseAllowEntry('*.corp.example')).toEqual({ kind: 'suffix', suffix: 'corp.example', port: undefined })
    expect(parseAllowEntry('.corp.example:8443')).toEqual({ kind: 'suffix', suffix: 'corp.example', port: 8443 })
    expect(parseAllowEntry('https://LLM.corp.example:9000/v1')).toEqual({ kind: 'exact', host: 'llm.corp.example', port: 9000 })
    expect(parseAllowEntry('10.20.0.0/16')).toMatchObject({ kind: 'cidr4', bits: 16 })
    expect(parseAllowEntry('[2001:db8::5]:443')).toEqual({ kind: 'exact', host: '2001:db8::5', port: 443 })
    expect(parseAllowEntry('2001:db8::/32')).toMatchObject({ kind: 'cidr6', bits: 32 })
    expect(parseAllowEntry('bad host!')).toBeUndefined()
    expect(parseAllowEntry('10.0.0.0/40')).toBeUndefined()
  })
})

describe('EgressPolicyMatcher', () => {
  it('open mode allows everything', () => {
    expect(new EgressPolicyMatcher(policy({ mode: 'open' })).check('example.com', 443)).toEqual({ allowed: true, reason: 'open' })
  })

  it('allowlist mode: loopback always, private by default, listed hosts, nothing else', () => {
    const m = new EgressPolicyMatcher(policy({ allow: ['llm.corp.example', '*.git.corp.example', '203.0.113.0/28', 'api.vendor.example:443'] }))
    expect(m.check('127.0.0.1').reason).toBe('loopback')
    expect(m.check('localhost', 11434).allowed).toBe(true)
    expect(m.check('10.9.8.7').reason).toBe('private')
    expect(m.check('LLM.corp.example.').reason).toBe('allowlist')
    expect(m.check('a.b.git.corp.example').allowed).toBe(true)
    expect(m.check('git.corp.example').allowed).toBe(true)
    expect(m.check('evilgit.corp.example').allowed).toBe(false)
    expect(m.check(PUBLIC_V4).allowed).toBe(true) // inside 203.0.113.0/28
    expect(m.check('203.0.113.99').allowed).toBe(false)
    expect(m.check('api.vendor.example', 443).allowed).toBe(true)
    expect(m.check('api.vendor.example', 80).allowed).toBe(false)
    expect(m.check('8.8.8.8')).toEqual({ allowed: false, reason: 'blocked' })
    // a name outside the list may still be an intranet host: it must be resolved first
    expect(m.check('wiki.example')).toEqual({ allowed: false, reason: 'resolve' })
  })

  it('without private networks, names outside the list are blocked outright', () => {
    const m = new EgressPolicyMatcher(policy({ allowPrivateNetworks: false }))
    expect(m.check('10.0.0.1').allowed).toBe(false)
    expect(m.check('wiki.example').reason).toBe('blocked')
    expect(m.check('::1').allowed).toBe(true)
  })

  it('model hosts are allowed only while allowModelHosts is on', () => {
    const hosts = hostsOfUrls(['https://api.model.example/v1', 'http://gpu.lab.example:8000/v1', undefined, 'not a url'])
    expect(hosts).toEqual(['api.model.example', 'gpu.lab.example:8000'])
    expect(new EgressPolicyMatcher(policy(), hosts).check('api.model.example', 443).reason).toBe('model')
    expect(new EgressPolicyMatcher(policy(), hosts).check('gpu.lab.example', 9000).allowed).toBe(false)
    expect(new EgressPolicyMatcher(policy({ allowModelHosts: false }), hosts).check('api.model.example', 443).allowed).toBe(false)
  })

  it('checks URLs with default ports; non-network schemes pass', () => {
    const m = new EgressPolicyMatcher(policy({ allow: ['api.vendor.example:443'] }))
    expect(m.checkUrl('https://api.vendor.example/x').allowed).toBe(true)
    expect(m.checkUrl('http://api.vendor.example/x').allowed).toBe(false)
    expect(m.checkUrl('data:text/plain,hi').allowed).toBe(true)
    expect(m.checkUrl('wss://203.0.113.1/socket').allowed).toBe(false)
  })
})

describe('guardedLookup', () => {
  const fake =
    (addrs: { address: string; family: number }[]) =>
    (_h: string, o: any, cb: any): void =>
      o?.all ? cb(null, addrs) : cb(null, addrs[0]!.address, addrs[0]!.family)
  const m = new EgressPolicyMatcher(policy())

  it('lets a name through when it resolves to intranet addresses', async () => {
    const r = await new Promise<any>((res) => guardedLookup(m, 'wiki.example', 443, fake([{ address: '10.1.1.1', family: 4 }]))('wiki.example', { all: true }, (e, a) => res({ e, a })))
    expect(r.e).toBeNull()
    expect(r.a).toEqual([{ address: '10.1.1.1', family: 4 }])
  })

  it('blocks a name that resolves to any public address (also single-address lookups)', async () => {
    const all = await new Promise<any>((res) => guardedLookup(m, 'x.example', 443, fake([{ address: '10.1.1.1', family: 4 }, { address: PUBLIC_V4, family: 4 }]))('x.example', { all: true }, (e) => res(e)))
    expect(all).toBeInstanceOf(EgressBlockedError)
    const one = await new Promise<any>((res) => guardedLookup(m, 'x.example', 443, fake([{ address: PUBLIC_V4, family: 4 }]))('x.example', {}, (e) => res(e)))
    expect(one).toBeInstanceOf(EgressBlockedError)
  })
})

function server(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const s = http.createServer(handler)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => s.close(() => r())) })
    })
  })
}

describe('guardFetch', () => {
  it('blocks the target before any request and checks every redirect hop', async () => {
    const seen: string[] = []
    const srv = await server((req, res) => {
      seen.push(req.url ?? '')
      if (req.url === '/hop') return void res.writeHead(302, { location: '/final' }).end()
      if (req.url === '/out') return void res.writeHead(302, { location: `http://${PUBLIC_V4}/steal` }).end()
      res.end('ok')
    })
    try {
      const m = new EgressPolicyMatcher(policy())
      const f = guardFetch(globalThis.fetch, () => m)
      expect(await (await f(`${srv.url}/hop`)).text()).toBe('ok')
      await expect(f(`${srv.url}/out`)).rejects.toBeInstanceOf(EgressBlockedError)
      await expect(f(`http://${PUBLIC_V4}/direct`)).rejects.toBeInstanceOf(EgressBlockedError)
      expect(seen).toEqual(['/hop', '/final', '/out'])
    } finally {
      await srv.close()
    }
  })

  it('drops credentials when a redirect changes origin', async () => {
    const auth: (string | undefined)[] = []
    const b = await server((req, res) => (auth.push(req.headers.authorization), res.end('b')))
    const a = await server((req, res) => (auth.push(req.headers.authorization), res.writeHead(307, { location: `${b.url}/x` }).end()))
    try {
      const f = guardFetch(globalThis.fetch, () => new EgressPolicyMatcher(policy()))
      expect(await (await f(a.url, { headers: { authorization: 'Bearer t' } })).text()).toBe('b')
      expect(auth).toEqual(['Bearer t', undefined])
    } finally {
      await a.close()
      await b.close()
    }
  })
})

describe('installEgressGuard (process-wide)', () => {
  afterEach(() => uninstallEgressGuard())

  const connectError = (make: () => net.Socket) =>
    new Promise<Error | undefined>((resolve) => {
      const s = make()
      s.once('connect', () => (s.destroy(), resolve(undefined)))
      s.once('secureConnect', () => (s.destroy(), resolve(undefined)))
      s.once('error', (e) => resolve(e))
    })

  it('blocks raw sockets, TLS, http and global fetch to hosts outside the list; loopback keeps working', async () => {
    const srv = await server((_q, r) => r.end('local'))
    const blocked: string[] = []
    const off = onEgressBlocked((e) => blocked.push(e.host))
    try {
      installEgressGuard(policy())
      expect(await connectError(() => net.connect({ host: PUBLIC_V4, port: 443 }))).toBeInstanceOf(EgressBlockedError)
      expect(await connectError(() => net.connect(80, PUBLIC_V4_B))).toBeInstanceOf(EgressBlockedError)
      expect(await connectError(() => tls.connect({ host: PUBLIC_V4, port: 443 }))).toBeInstanceOf(EgressBlockedError)
      const httpErr = await new Promise<Error>((resolve) => http.get(`http://${PUBLIC_V4}/`, () => resolve(new Error('connected'))).once('error', resolve))
      expect(httpErr).toBeInstanceOf(EgressBlockedError)
      await expect(fetch(`http://${PUBLIC_V4_B}/`)).rejects.toBeInstanceOf(EgressBlockedError)
      expect(await (await fetch(srv.url)).text()).toBe('local')
      const port = Number(new URL(srv.url).port)
      expect(await connectError(() => net.connect(port, '127.0.0.1'))).toBeUndefined()
      expect(blocked).toContain(PUBLIC_V4)
      expect(blocked).toContain(PUBLIC_V4_B)
    } finally {
      off()
      await srv.close()
    }
  })

  it('checks the original destination before HTTP proxy dispatch and HTTPS tunneling', async () => {
    let calls = 0
    const proxy = await server((_req, res) => { calls++; res.end('unexpected') })
    const proxyEnv = { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url }
    const web = new http.Agent({ proxyEnv, keepAlive: true })
    const secure = new https.Agent({ proxyEnv })
    const before = (http.Agent.prototype as any).addRequest
    try {
      const off = installEgressGuard(policy())
      installEgressGuard(policy())
      const request = (tls: boolean) => new Promise<Error>((resolve) => {
        const onResponse = (res: http.IncomingMessage) => { res.resume(); resolve(new Error('unexpected response')) }
        const req = tls ? https.get('https://' + PUBLIC_V4 + '/', { agent: secure }, onResponse)
          : http.get('http://' + PUBLIC_V4 + '/', { agent: web }, onResponse)
        req.once('error', resolve)
      })
      expect(await request(false)).toMatchObject({ code: 'ODE_EGRESS_BLOCKED', host: PUBLIC_V4, port: 80 })
      expect(await request(true)).toMatchObject({ code: 'ODE_EGRESS_BLOCKED', host: PUBLIC_V4, port: 443 })
      expect(calls).toBe(0)
      // One explicit origin on the same local proxy may pass. Revoking it
      // must take effect on the next request, even on a pooled connection.
      installEgressGuard(policy({ allow: [PUBLIC_V4 + ':80'] }))
      expect((await request(false)).message).toBe('unexpected response')
      expect(calls).toBe(1)
      installEgressGuard(policy())
      expect(await request(false)).toBeInstanceOf(EgressBlockedError)
      expect(calls).toBe(1)
      off()
      expect((http.Agent.prototype as any).addRequest).toBe(before)
    } finally {
      web.destroy()
      secure.destroy()
      await proxy.close()
    }
  })

  it('allowlisted public addresses and the open mode pass through to the real connect', async () => {
    installEgressGuard(policy({ allow: [PUBLIC_V4] }))
    // allowed: the socket is handed to the real connect (we only check it is not refused by the guard)
    const s = net.connect({ host: PUBLIC_V4, port: 9, timeout: 50 })
    const e = await new Promise<Error | undefined>((resolve) => {
      s.once('error', resolve)
      s.once('timeout', () => (s.destroy(), resolve(undefined)))
      s.once('connect', () => (s.destroy(), resolve(undefined)))
    })
    expect(e).not.toBeInstanceOf(EgressBlockedError)
    installEgressGuard(policy({ mode: 'open' }))
    const s2 = net.connect({ host: PUBLIC_V4_B, port: 9, timeout: 50 })
    const e2 = await new Promise<Error | undefined>((resolve) => {
      s2.once('error', resolve)
      s2.once('timeout', () => (s2.destroy(), resolve(undefined)))
      s2.once('connect', () => (s2.destroy(), resolve(undefined)))
    })
    expect(e2).not.toBeInstanceOf(EgressBlockedError)
  })

  it('a name outside the list connects only when it resolves to loopback / intranet', async () => {
    const srv = await server((_q, r) => r.end('via-name'))
    try {
      installEgressGuard(policy())
      const port = Number(new URL(srv.url).port)
      const lookupLocal = (_h: string, o: any, cb: any) => (o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))
      const lookupPublic = (_h: string, o: any, cb: any) => (o?.all ? cb(null, [{ address: PUBLIC_V4, family: 4 }]) : cb(null, PUBLIC_V4, 4))
      expect(await connectError(() => net.connect({ host: 'svc.intranet.test', port, lookup: lookupLocal as any }))).toBeUndefined()
      expect(await connectError(() => net.connect({ host: 'svc.public.test', port, lookup: lookupPublic as any }))).toBeInstanceOf(EgressBlockedError)
    } finally {
      await srv.close()
    }
  })

  it('uninstall restores the original functions', () => {
    const before = net.Socket.prototype.connect
    const f = globalThis.fetch
    installEgressGuard(policy())
    expect(net.Socket.prototype.connect).not.toBe(before)
    uninstallEgressGuard()
    expect(net.Socket.prototype.connect).toBe(before)
    expect(globalThis.fetch).toBe(f)
  })
})

describe('assertRemoteAllowed (git remotes fetched by the app)', () => {
  it('checks URL and scp-style remotes; local paths pass', async () => {
    const m = new EgressPolicyMatcher(policy({ allow: ['git.corp.example'] }))
    await expect(assertRemoteAllowed('https://git.corp.example/team/plugin.git', m)).resolves.toBeUndefined()
    await expect(assertRemoteAllowed('git@git.corp.example:team/plugin.git', m)).resolves.toBeUndefined()
    await expect(assertRemoteAllowed(`https://${PUBLIC_V4}/x.git`, m)).rejects.toBeInstanceOf(EgressBlockedError)
    await expect(assertRemoteAllowed(`git@${PUBLIC_V4}:x.git`, m)).rejects.toBeInstanceOf(EgressBlockedError)
    await expect(assertRemoteAllowed('ssh://git@203.0.113.3:2222/x.git', m)).rejects.toBeInstanceOf(EgressBlockedError)
    await expect(assertRemoteAllowed('/srv/plugins/x', m)).resolves.toBeUndefined()
    await expect(assertRemoteAllowed('C:/plugins/x', m)).resolves.toBeUndefined()
    await expect(assertRemoteAllowed('file:///srv/x.git', m)).resolves.toBeUndefined()
    await expect(assertRemoteAllowed(`https://${PUBLIC_V4}/x.git`, new EgressPolicyMatcher(policy({ mode: 'open' })))).resolves.toBeUndefined()
  })
})
