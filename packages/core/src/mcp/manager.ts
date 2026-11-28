import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { z } from 'zod'
import { classifyMcpBrowserCall } from '../permission/mcp-sensitive'
import { truncate, type AgentTool } from '../tools/types'
import { imageSize, type ToolImage } from '../context/images'
import { callTimeoutMs, maxTotalMs, timedOut, timeoutMessage } from './call-timeout'
import { expandConfig, mcpToolName, transportKind, withoutBlockedMcpEnv, type McpServerConfig, type McpTransportKind } from './config'

export interface McpToolInfo {
  /** name exposed to the model: mcp__<server>__<tool> */
  name: string
  /** the server's own tool name */
  tool: string
  description: string
  readOnly?: boolean
}

export interface McpServerStatus {
  name: string
  transport?: McpTransportKind
  /** command line or URL, for display (env and headers are never included) */
  target: string
  status: 'connecting' | 'connected' | 'failed' | 'disabled'
  error?: string
  server?: { name: string; version: string }
  tools: McpToolInfo[]
}

export interface McpManagerOptions {
  /** session cwd: default working directory for stdio servers */
  cwd: string
  /** env used for ${VAR} expansion in untrusted/workspace configs (not passed to servers wholesale) */
  env?: NodeJS.ProcessEnv
  /** env used for ${VAR} expansion in global trustedServers (e.g. ~/.ode/settings.json with vault tokens) */
  trustedEnv?: NodeJS.ProcessEnv
  /** server names allowed to expand `trustedEnv` */
  trustedServers?: Iterable<string>
  connectTimeoutMs?: number
  clientInfo?: { name: string; version: string }
  onChange?: (status: McpServerStatus[]) => void
}

interface Conn {
  status: McpServerStatus
  config: McpServerConfig
  client?: Client
  rawTools: Array<{ name: string; description?: string; inputSchema: any; annotations?: any }>
  stderr: string
  /** was connected, then the server stopped on its own (crash, exit): started again on the next chat / call */
  dropped?: string
  /** the start-again in flight (one at a time) */
  revive?: Promise<void>
  /** when the last start-again failed (no new try for REVIVE_PAUSE_MS) */
  reviveFailedAt?: number
  /** never connected (failed when Ode Agent started it or on Restart): tried again by a new chat, the MCP page, the next message */
  retry?: boolean
  /** the last try timed out: wait longer before the next (each try would hold a chat up) */
  timedOut?: boolean
}

/** after a failed start-again, calls say so without trying again for this long (a server that dies at once) */
const REVIVE_PAUSE_MS = 10_000
/** the same after a try that timed out */
const TIMEOUT_PAUSE_MS = 60_000
/** a new chat / message waits at most this long for a server that never connected; it goes on connecting meanwhile */
const RETRY_WAIT_MS = 3_000

/**
 * Connects to the configured MCP servers and exposes their tools as AgentTools named
 * `mcp__<server>__<tool>`. Calls go through the normal permission engine (kind "exec": ask by default).
 * Connection failures never throw: they are reported in `status()`.
 */
export class McpManager {
  private conns = new Map<string, Conn>()
  private started?: Promise<void>
  private shut = false
  private upAgain = 0
  constructor(
    configs: Record<string, McpServerConfig>,
    private o: McpManagerOptions,
  ) {
    const trusted = new Set(o.trustedServers ?? [])
    const baseEnv = withoutBlockedMcpEnv(o.env ?? process.env)
    const hiEnv = o.trustedEnv ? withoutBlockedMcpEnv(o.trustedEnv) : baseEnv
    for (const [name, raw] of Object.entries(configs ?? {})) {
      const config = expandConfig(raw, trusted.has(name) ? hiEnv : baseEnv)
      const transport = transportKind(config)
      const target = config.url ?? [config.command, ...(config.args ?? [])].filter(Boolean).join(' ')
      this.conns.set(name, {
        config,
        rawTools: [],
        stderr: '',
        status: {
          name,
          transport,
          target,
          status: config.disabled ? 'disabled' : 'connecting',
          tools: [],
          ...(transport ? {} : { status: 'failed' as const, error: 'config needs "command" (stdio) or "url" (http)' }),
        },
      })
    }
  }

  /** Connect every enabled server in parallel. Safe to call more than once. */
  start(): Promise<void> {
    if (!this.started) {
      this.started = Promise.all([...this.conns.keys()].map((n) => this.connect(n))).then(() => {})
      return this.started
    }
    // a server that stopped on its own since is started again before a new chat takes its tools; one that never
    // connected is tried again (waiting a short while for it)
    return this.started.then(() =>
      Promise.all([...this.conns.keys()].map((n) => (this.conns.get(n)!.retry ? upTo(this.reviveDropped(n), RETRY_WAIT_MS) : this.reviveDropped(n)))).then(() => {}),
    )
  }

  /**
   * Try again the servers that never connected (not more than every 10 s; 60 s after a timeout), waiting a short while.
   * Returns a number that goes up each time one of them connects: a chat built before must rebuild to get its tools.
   */
  async retryFailed(): Promise<number> {
    await this.started
    await Promise.all([...this.conns.keys()].filter((n) => this.conns.get(n)!.retry).map((n) => upTo(this.reviveDropped(n), RETRY_WAIT_MS)))
    return this.upAgain
  }

  /** see retryFailed() */
  get version() {
    return this.upAgain
  }

  /** start a server again that was connected and then stopped on its own; no-op otherwise (or right after a failed try) */
  private reviveDropped(name: string): Promise<void> {
    const c = this.conns.get(name)!
    if (this.shut || c.client || !(c.dropped || c.retry) || c.config.disabled) return Promise.resolve()
    if (c.revive) return c.revive
    if (c.reviveFailedAt !== undefined && Date.now() - c.reviveFailedAt < (c.timedOut ? TIMEOUT_PAUSE_MS : REVIVE_PAUSE_MS)) return Promise.resolve()
    c.stderr = ''
    Object.assign(c.status, { status: 'connecting', error: undefined })
    c.revive = this.connect(name).then(async () => {
      c.revive = undefined
      if (c.client && this.shut) {
        // closed while it was starting: do not leave it running
        const client = c.client
        c.client = undefined
        await client.close().catch(() => {})
      }
      if (c.client) {
        if (c.retry) this.upAgain++
        c.dropped = c.retry = c.timedOut = c.reviveFailedAt = undefined
      } else c.reviveFailedAt = Date.now()
    })
    return c.revive
  }

  /** true after close(): a chat built on this manager must rebuild to reach the servers again */
  get closed() {
    return this.shut
  }

  get size() {
    return this.conns.size
  }

  status(): McpServerStatus[] {
    return [...this.conns.values()].map((c) => ({ ...c.status, tools: [...c.status.tools] }))
  }

  /** Reconnect one server (e.g. after it crashed or its config changed). */
  async restart(name: string) {
    const c = this.conns.get(name)
    if (!c) throw new Error(`Unknown MCP server ${name}`)
    await c.revive
    const old = c.client
    c.client = undefined
    await old?.close().catch(() => {})
    c.dropped = c.retry = c.timedOut = c.reviveFailedAt = undefined
    c.rawTools = []
    c.stderr = ''
    Object.assign(c.status, { status: 'connecting', error: undefined, tools: [] })
    await this.connect(name)
  }

  private changed() {
    this.o.onChange?.(this.status())
  }

  private async connect(name: string) {
    const c = this.conns.get(name)!
    if (c.status.status !== 'connecting') return
    this.changed()
    const cfg = c.config
    let transport: Transport | undefined
    try {
      if (c.status.transport === 'stdio') {
        const t = new StdioClientTransport({
          command: cfg.command!,
          args: cfg.args ?? [],
          // Only a safe default env (PATH, HOME, ...) plus the server's own `env` reaches the child: no API keys.
          env: cfg.env,
          cwd: cfg.cwd ? path.resolve(this.o.cwd, cfg.cwd) : this.o.cwd,
          stderr: 'pipe',
        })
        t.stderr?.on('data', (d: Buffer) => {
          c.stderr = (c.stderr + d.toString()).slice(-2000)
        })
        transport = t
      } else if (c.status.transport === 'sse') {
        transport = new SSEClientTransport(new URL(cfg.url!), { requestInit: { headers: cfg.headers } })
      } else {
        transport = new StreamableHTTPClientTransport(new URL(cfg.url!), { requestInit: { headers: cfg.headers } })
      }
      const client = new Client(this.o.clientInfo ?? { name: 'ode-agent', version: '0.3.0' })
      const timeout = this.o.connectTimeoutMs ?? 20_000
      await withTimeout(client.connect(transport, { timeout }), timeout, `timed out after ${timeout} ms`)
      const tools: Conn['rawTools'] = []
      let cursor: string | undefined
      do {
        const r = await client.listTools(cursor ? { cursor } : undefined, { timeout })
        tools.push(...(r.tools as Conn['rawTools']))
        cursor = r.nextCursor
      } while (cursor)
      client.onclose = () => {
        if (c.client !== client) return
        c.client = undefined
        const why = lastLine(c.stderr) ?? 'connection closed'
        c.dropped = why
        Object.assign(c.status, { status: 'failed', error: why })
        this.changed()
      }
      c.client = client
      c.rawTools = tools
      const v = client.getServerVersion()
      Object.assign(c.status, {
        status: 'connected',
        error: undefined,
        server: v ? { name: v.name, version: v.version } : undefined,
        tools: tools.map((t) => ({
          name: mcpToolName(name, t.name),
          tool: t.name,
          description: (t.description ?? '').trim(),
          readOnly: t.annotations?.readOnlyHint === true || undefined,
        })),
      })
    } catch (e: any) {
      // A failed connect must not leave a child process or a reconnecting SSE stream behind.
      await transport?.close().catch(() => {})
      const stderr = lastLine(c.stderr)
      // never connected: tried again later (a new chat, the MCP page, the next message) instead of staying failed until Restart
      if (!c.dropped && !this.shut) Object.assign(c, { retry: true, reviveFailedAt: Date.now() })
      c.timedOut = /^timed out after/.test(e?.message ?? '')
      Object.assign(c.status, { status: 'failed', error: [describeError(e), stderr && `stderr: ${stderr}`].filter(Boolean).join(' · ') })
    }
    this.changed()
  }

  /** AgentTools for every tool of every connected server. */
  /** `exclude`: server names left out (e.g. a plugin's servers in a session that didn't pick that plugin) */
  tools(o: { exclude?: ReadonlySet<string> } = {}): AgentTool[] {
    const out: AgentTool[] = []
    for (const [server, c] of this.conns) {
      // a server that stopped on its own keeps its tools: the next call starts it again
      if ((c.status.status !== 'connected' && !c.dropped) || o.exclude?.has(server)) continue
      for (const t of c.rawTools) {
        const name = mcpToolName(server, t.name)
        const description = `[MCP server "${server}"] ${t.description ?? t.name}`.slice(0, 1024)
        out.push({
          name,
          description,
          source: `mcp:${server}`,
          inputSchema: z.any(),
          jsonSchema: normalizeSchema(t.inputSchema),
          kind: 'exec',
          subject: () => ({ tool: name, kind: 'exec' }),
          // BL-098: browser MCP servers (e.g. Playwright MCP): paying, sending, signing in… always ask
          sensitive: async (input: unknown) => classifyMcpBrowserCall(name, input),
          preview: (input) => `${server} › ${t.name}\n${JSON.stringify(input ?? {}, null, 2).slice(0, 1500)}`,
          execute: async (input, ctx) => {
            if (this.shut) return { output: `MCP server "${server}" was restarted (or the MCP settings changed) while this chat was working. The new connection is used from the next message; try again then.`, isError: true }
            if (!c.client && c.dropped) {
              const why = c.dropped
              await this.reviveDropped(server)
              if (this.shut) return { output: `MCP server "${server}" was restarted (or the MCP settings changed) while this chat was working. The new connection is used from the next message; try again then.`, isError: true }
              if (!c.client && c.status.transport !== 'stdio') return { output: `MCP server "${server}" could not be reached (${c.status.error ?? why}). Check that it is running and the address on the MCP page is right, then try again.`, isError: true }
              if (!c.client) return { output: `MCP server "${server}" stopped (${why}) and could not be started again${c.status.error && c.status.error !== why ? `: ${c.status.error}` : ''}. Check it on the MCP page (Restart), then try again.`, isError: true }
            }
            if (!c.client) return { output: `MCP server "${server}" is not connected${c.status.error ? `: ${c.status.error}` : ''}`, isError: true }
            if (!c.rawTools.some((x) => x.name === t.name)) return { output: `MCP server "${server}" no longer offers the tool "${t.name}" (it was started again with a different tool list).`, isError: true }
            let client = c.client
            let r: any
            for (let tries = 0; ; tries++) {
              const timeoutMs = callTimeoutMs(c.config)
              try {
                // progress from the server restarts the wait (a long job that says how far it is goes on, up to maxTotalMs)
                r = await client.callTool({ name: t.name, arguments: input ?? {} }, undefined, {
                  signal: ctx.signal,
                  timeout: timeoutMs,
                  resetTimeoutOnProgress: true,
                  maxTotalTimeout: maxTotalMs(timeoutMs),
                  onprogress: () => {},
                })
                break
              } catch (e) {
                const late = ctx.signal?.aborted || this.shut ? undefined : timedOut(e)
                if (late && c.client === client) return { output: timeoutMessage(server, t.name, late, timeoutMs, c.config.timeout), isError: true }
                // the server stopped during this call: say so plainly (it is started again for the next call, not this one:
                // the call may already have done something)
                if (c.client !== client && !this.shut && !ctx.signal?.aborted)
                  return { output: `MCP server "${server}" stopped while running "${t.name}"${c.dropped && c.dropped !== 'connection closed' ? ` (${c.dropped})` : ''}. It is started again for the next call; check whether this one already took effect before repeating it.`, isError: true }
                // a remote server that restarted (its session is gone) or cannot be reached: connect again
                const lost = c.status.transport !== 'stdio' && !this.shut && !ctx.signal?.aborted ? remoteLost(e) : undefined
                if (!lost) throw e
                const why = describeError(e)
                this.dropRemote(c, client, why)
                if (lost === 'maybe-ran')
                  return { output: `MCP server "${server}" lost the connection while running "${t.name}" (${why}). It is connected again for the next call; check whether this one already took effect before repeating it.`, isError: true }
                // the request did not reach the server (or it did not know the session): safe to send it once more
                if (tries === 0) await this.reviveDropped(server)
                if (this.shut) return { output: `MCP server "${server}" was restarted (or the MCP settings changed) while this chat was working. The new connection is used from the next message; try again then.`, isError: true }
                if (tries > 0 || !c.client) return { output: `MCP server "${server}" could not be reached (${c.status.error && c.status.error !== why ? c.status.error : why}). Check that it is running and the address on the MCP page is right; it is connected again on the next call — try again then.`, isError: true }
                if (!c.rawTools.some((x) => x.name === t.name)) return { output: `MCP server "${server}" no longer offers the tool "${t.name}" (it was connected again with a different tool list).`, isError: true }
                client = c.client
              }
            }
            const images = saveMcpImages(r, server)
            return { output: truncate(formatContent(r, images)), isError: !!r.isError, ...(images.length ? { images: images.map(({ index: _i, ...img }) => img) } : {}) }
          },
        })
      }
    }
    return out
  }

  /** a remote server's connection is gone (restarted, down): forget it so the next call or chat connects again */
  private dropRemote(c: Conn, client: Client, why: string) {
    if (c.client !== client) return
    c.client = undefined
    c.dropped = why
    Object.assign(c.status, { status: 'failed', error: why })
    void client.close().catch(() => {})
    this.changed()
  }

  async close() {
    this.shut = true
    await Promise.all([...this.conns.values()].map(async (c) => {
      const client = c.client
      c.client = undefined
      await client?.close().catch(() => {})
    }))
  }
}

/**
 * Did a call to a remote (http/sse) server fail because the connection is gone?
 * 'not-run': the request never reached the server, or the server no longer knew the session (it restarted): safe to send
 * again. 'maybe-ran': the connection broke after the request was sent. undefined: any other error (left as it is).
 */
function remoteLost(e: any): 'not-run' | 'maybe-ran' | undefined {
  const msg = String(e?.message ?? '')
  if (e?.code === 404 || /\(HTTP 404\)/.test(msg)) return 'not-run'
  const code = e?.cause?.code ?? e?.code
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) return 'not-run'
  if (['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED'].includes(code) || /^fetch failed/.test(msg)) return 'maybe-ran'
  return undefined
}

function lastLine(s: string): string | undefined {
  const lines = s.trim().split('\n').filter(Boolean)
  return lines.length ? lines.slice(-2).join(' ').slice(0, 300) : undefined
}

/** wait for `p`, but not longer than `ms` (it goes on) */
function upTo(p: Promise<void>, ms: number): Promise<void> {
  let t: NodeJS.Timeout
  return Promise.race([p, new Promise<void>((r) => (t = setTimeout(r, ms)).unref())]).finally(() => clearTimeout(t))
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let t: NodeJS.Timeout
  return Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error(msg)), ms)))]).finally(() => clearTimeout(t))
}

/** Model APIs want an object schema; drop the draft marker some APIs reject. */
function normalizeSchema(s: any): Record<string, unknown> {
  const { $schema: _d, ...rest } = s && typeof s === 'object' ? s : {}
  return { type: 'object', properties: {}, ...rest }
}

/** where image content from MCP tools is written so it can be attached to model calls (BL-061b) */
export function mcpImageDir(): string {
  return path.join(os.tmpdir(), 'agent-tool-images')
}

const MCP_IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
const MAX_MCP_IMAGE_FILES = 80
const MAX_MCP_IMAGE_AGE_MS = 24 * 60 * 60 * 1000

function pruneMcpImages(dir: string, now = Date.now()): void {
  try {
    const entries = fs
      .readdirSync(dir)
      .map((name) => {
        const file = path.join(dir, name)
        try {
          const st = fs.lstatSync(file)
          return st.isFile() && !st.isSymbolicLink() ? { file, mtimeMs: st.mtimeMs } : undefined
        } catch {
          return undefined
        }
      })
      .filter((x): x is { file: string; mtimeMs: number } => x !== undefined)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (let i = 0; i < entries.length; i++) {
      if (i >= MAX_MCP_IMAGE_FILES || now - entries[i]!.mtimeMs > MAX_MCP_IMAGE_AGE_MS) {
        try {
          fs.unlinkSync(entries[i]!.file)
        } catch {}
      }
    }
  } catch {}
}

/** write the image items of an MCP tool result to files (png/jpeg/gif/webp only); failures are skipped */
export function saveMcpImages(r: any, server: string, dir = mcpImageDir()): Array<ToolImage & { index: number }> {
  const out: Array<ToolImage & { index: number }> = []
  ;(r?.content ?? []).forEach((item: any, index: number) => {
    const ext = item?.type === 'image' ? MCP_IMAGE_EXT[String(item.mimeType).toLowerCase()] : undefined
    if (!ext || typeof item.data !== 'string') return
    try {
      const buf = Buffer.from(item.data, 'base64')
      if (!buf.byteLength) return
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const file = path.join(dir, `${server.replace(/[^\w.-]/g, '_').slice(0, 40)}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${ext}`)
      fs.writeFileSync(file, buf, { mode: 0o600 })
      const size = imageSize(buf)
      out.push({ path: file, mediaType: String(item.mimeType).toLowerCase(), ...(size ?? {}), bytes: buf.byteLength, index })
    } catch {}
  })
  if (out.length) pruneMcpImages(dir)
  return out
}

function formatContent(r: any, images: Array<ToolImage & { index: number }> = []): string {
  if (r.toolResult !== undefined) return typeof r.toolResult === 'string' ? r.toolResult : JSON.stringify(r.toolResult, null, 2)
  const parts: string[] = []
  ;(r.content ?? []).forEach((item: any, index: number) => {
    const saved = images.find((x) => x.index === index)
    if (saved) parts.push(`[image: ${saved.mediaType}${saved.width ? `, ${saved.width}×${saved.height}` : ''}, saved to ${saved.path}]`)
    else if (item.type === 'text') parts.push(item.text)
    else if (item.type === 'image' || item.type === 'audio') parts.push(`[${item.type}: ${item.mimeType}, ${Math.round((item.data?.length ?? 0) * 0.75)} bytes]`)
    else if (item.type === 'resource') parts.push(item.resource?.text ?? `[resource ${item.resource?.uri}]`)
    else if (item.type === 'resource_link') parts.push(`[resource link ${item.uri}${item.name ? ` (${item.name})` : ''}]`)
    else parts.push(JSON.stringify(item))
  })
  if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent, null, 2))
  return parts.join('\n') || '(no content)'
}

/** "fetch failed" alone is useless; include the network cause (e.g. ECONNREFUSED 127.0.0.1:59999). */
function describeError(e: any): string {
  const msg = e?.message ?? String(e)
  const cause = e?.cause
  const detail = cause?.code ? `${cause.code}${cause.address ? ` ${cause.address}${cause.port ? ':' + cause.port : ''}` : ''}` : cause?.message
  return detail && !msg.includes(detail) ? `${msg} (${detail})` : msg
}
