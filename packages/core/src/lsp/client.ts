/**
 * BL-072: a small Language Server Protocol client (JSON-RPC 2.0 over stdio with Content-Length framing).
 * Our own implementation — just what the Diagnostics / FindReferences / RenameSymbol tools need.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

export interface LspPosition { line: number; character: number }
export interface LspRange { start: LspPosition; end: LspPosition }
export interface LspLocation { uri: string; range: LspRange }
export interface LspDiagnostic { range: LspRange; severity?: 1 | 2 | 3 | 4; code?: string | number; source?: string; message: string }
export interface LspTextEdit { range: LspRange; newText: string }
export interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>
  documentChanges?: Array<{ textDocument: { uri: string; version?: number | null }; edits: LspTextEdit[] } | { kind: string; [k: string]: unknown }>
}

export const toUri = (abs: string) => pathToFileURL(abs).href
export const fromUri = (uri: string) => (uri.startsWith('file:') ? fileURLToPath(uri) : uri)

/** encode one JSON-RPC message with its LSP header */
export function encodeMessage(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}

/** incremental decoder: feed chunks, get whole messages (bodies are counted in bytes, not characters) */
export class MessageReader {
  private buf: Buffer = Buffer.alloc(0)
  constructor(private onMessage: (m: any) => void, private maxBytes = 64 * 1024 * 1024) {}
  push(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n')
      if (end < 0) return
      const header = this.buf.subarray(0, end).toString('ascii')
      const m = /content-length:\s*(\d+)/i.exec(header)
      if (!m) { this.buf = this.buf.subarray(end + 4); continue }
      const len = Number(m[1])
      if (len > this.maxBytes) throw new Error(`LSP message too large (${len} bytes)`)
      if (this.buf.length < end + 4 + len) return
      const body = this.buf.subarray(end + 4, end + 4 + len).toString('utf8')
      this.buf = this.buf.subarray(end + 4 + len)
      try {
        this.onMessage(JSON.parse(body))
      } catch {}
    }
  }
}

const LANGUAGE_IDS: Record<string, string> = {
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescriptreact',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascriptreact',
  '.py': 'python', '.pyi': 'python', '.go': 'go', '.rs': 'rust',
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.java': 'java',
}
export const languageIdOf = (file: string) => LANGUAGE_IDS[path.extname(file).toLowerCase()] ?? 'plaintext'

export interface LspClientOptions {
  command: string
  args: string[]
  root: string
  /** server name for messages, e.g. "typescript-language-server" */
  name: string
  env?: NodeJS.ProcessEnv
  /** ms to wait for `initialize` (default 20 s) */
  startTimeoutMs?: number
  /** ms to wait for any other request (default 20 s) */
  requestTimeoutMs?: number
  /** ms a references/rename call waits for a just-opened file's project to load (default 10 s) */
  readyTimeoutMs?: number
  initializationOptions?: unknown
}

interface DocState { version: number; text: string }
interface DiagState { diagnostics: LspDiagnostic[]; version?: number; at: number; seq: number }

export class LspClient {
  readonly name: string
  readonly root: string
  private child?: ChildProcess
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private docs = new Map<string, DocState>()
  private diags = new Map<string, DiagState>()
  private diagSeq = 0
  private warm = new Set<string>()
  /** files changed since their last publish; servers may skip re-publishing unchanged results */
  private stale = new Set<string>()
  private diagWaiters = new Set<() => void>()
  private started?: Promise<void>
  private exited = false
  private stderrTail = ''
  capabilities: Record<string, any> = {}
  lastUsed = Date.now()
  /** BL-072c: when this server was started (ms), for the Language servers page */
  readonly startedAt = Date.now()

  constructor(private o: LspClientOptions) {
    this.name = o.name
    this.root = path.resolve(o.root)
  }

  get alive() { return !this.exited && !!this.child }
  /** BL-256: the last lines the server wrote to stderr (for "Show output" on the Language servers page) */
  get stderrLog(): string { return lspStderrLog(this.stderrTail) }
  /** BL-072c: OS process id while running */
  get pid(): number | undefined { return this.alive ? this.child?.pid : undefined }
  /** BL-072c: files this server has open (synced by our tools) */
  get openFiles(): number { return this.docs.size }
  /** BL-072c: errors / warnings the server last published for the open files */
  diagnosticCounts(): { errors: number; warnings: number } {
    let errors = 0
    let warnings = 0
    for (const d of this.diags.values()) for (const x of d.diagnostics) {
      if ((x.severity ?? 1) === 1) errors++
      else if (x.severity === 2) warnings++
    }
    return { errors, warnings }
  }

  start(): Promise<void> {
    return (this.started ??= this.doStart())
  }

  private async doStart() {
    const child = spawn(this.o.command, this.o.args, { cwd: this.root, env: this.o.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.o.command) })
    this.child = child
    const reader = new MessageReader((m) => this.onMessage(m))
    child.stdout!.on('data', (d: Buffer) => { try { reader.push(d) } catch (e: any) { this.fail(e) } })
    child.stderr!.on('data', (d: Buffer) => { this.stderrTail = (this.stderrTail + d.toString()).slice(-4000) })
    child.stdin!.on('error', () => {})
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve())
      child.once('error', (e) => reject(e))
    })
    child.once('exit', (code, sig) => {
      this.exited = true
      // BL-256: the line that says what went wrong, not the runtime's footer ("Node.js v24", "}")
      const why = lspStderrSummary(this.stderrTail)
      this.fail(new Error(`${this.name} exited (${sig ?? code})${why ? `: ${why}` : ''}`))
    })
    // stdio pipes would keep a CLI process alive after its work is done
    for (const s of [child.stdin, child.stdout, child.stderr] as any[]) s?.unref?.()
    child.unref()
    await spawned
    const rootUri = toUri(this.root)
    const res = await this.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'ode-agent' },
      rootUri,
      rootPath: this.root,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.root) }],
      initializationOptions: this.o.initializationOptions,
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'], failureHandling: 'abort' }, configuration: true, workspaceFolders: true, symbol: {}, fileOperations: { willRename: true, didRename: true, didCreate: true, didDelete: true } },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          publishDiagnostics: { relatedInformation: false, versionSupport: true },
          references: {},
          rename: { prepareSupport: true },
          definition: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
        window: { workDoneProgress: false },
      },
    }, this.o.startTimeoutMs ?? 20_000)
    this.capabilities = res?.capabilities ?? {}
    this.notify('initialized', {})
  }

  private fail(e: Error) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(e) }
    this.pending.clear()
    for (const w of this.diagWaiters) w()
  }

  private send(msg: unknown) {
    if (!this.child || this.exited) throw new Error(`${this.name} is not running`)
    this.child.stdin!.write(encodeMessage(msg))
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: '2.0', method, params })
  }

  request<T = any>(method: string, params: unknown, timeoutMs = this.o.requestTimeoutMs ?? 20_000, signal?: AbortSignal): Promise<T> {
    this.lastUsed = Date.now()
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        try { this.notify('$/cancelRequest', { id }) } catch {}
        reject(new Error(`${this.name} did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs) // stays ref'd: a CLI run must not exit while it waits for the server
      this.pending.set(id, { resolve, reject, timer })
      signal?.addEventListener('abort', () => {
        const p = this.pending.get(id)
        if (!p) return
        clearTimeout(p.timer)
        this.pending.delete(id)
        try { this.notify('$/cancelRequest', { id }) } catch {}
        reject(new Error('Interrupted'))
      }, { once: true })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (e: any) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
    })
  }

  private onMessage(m: any) {
    if (m && 'id' in m && m.id !== null && !('method' in m)) {
      const p = this.pending.get(m.id)
      if (!p) return
      clearTimeout(p.timer)
      this.pending.delete(m.id)
      if (m.error) p.reject(new Error(`${this.name}: ${m.error.message ?? 'request failed'}`))
      else p.resolve(m.result)
      return
    }
    if (m?.method === 'textDocument/publishDiagnostics') {
      const file = path.resolve(fromUri(m.params.uri))
      this.diags.set(file, { diagnostics: m.params.diagnostics ?? [], version: m.params.version, at: Date.now(), seq: ++this.diagSeq })
      this.stale.delete(file)
      for (const w of this.diagWaiters) w()
      return
    }
    if (m && 'id' in m && m.method) {
      // server → client requests: answer the ones servers block on, decline the rest
      let result: unknown = null
      if (m.method === 'workspace/configuration') result = (m.params?.items ?? []).map(() => null)
      else if (m.method === 'workspace/workspaceFolders') result = [{ uri: toUri(this.root), name: path.basename(this.root) }]
      else if (m.method === 'workspace/applyEdit') result = { applied: false, failureReason: 'edits are applied by the agent' }
      try { this.send({ jsonrpc: '2.0', id: m.id, result }) } catch {}
    }
  }

  /** open the file, or send its new text when it changed on disk since we last told the server */
  sync(abs: string): boolean {
    const file = path.resolve(abs)
    const text = fs.readFileSync(file, 'utf8')
    const doc = this.docs.get(file)
    const uri = toUri(file)
    if (!doc) {
      this.docs.set(file, { version: 1, text })
      this.diags.delete(file)
      this.notify('textDocument/didOpen', { textDocument: { uri, languageId: languageIdOf(file), version: 1, text } })
      return true
    }
    if (doc.text === text) return false
    doc.version++
    doc.text = text
    // keep the old result: typescript-language-server, for one, sends nothing when a change leaves it unchanged
    if (this.diags.has(file)) this.stale.add(file)
    this.notify('textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] })
    this.notify('textDocument/didSave', { textDocument: { uri } })
    return true
  }

  /** tell the server files changed on disk: open ones get their new text, the rest a watched-files event */
  filesChanged(files: string[]) {
    const closed: string[] = []
    for (const f of files) {
      if (this.isOpen(f)) this.sync(f)
      else closed.push(f)
    }
    if (closed.length) this.notify('workspace/didChangeWatchedFiles', { changes: closed.map((f) => ({ uri: toUri(path.resolve(f)), type: 2 })) })
  }

  /**
   * BL-072d: files were moved, created or deleted on disk. Open documents at old or deleted paths are closed, the
   * server hears `workspace/didRenameFiles` (when it registered for it) and watched-file events either way.
   */
  filesMoved(o: { renamed?: Array<{ from: string; to: string }>; created?: string[]; deleted?: string[]; changed?: string[] }) {
    const renamed = (o.renamed ?? []).map((r) => ({ from: path.resolve(r.from), to: path.resolve(r.to) }))
    const gone = [...renamed.map((r) => r.from), ...(o.deleted ?? []).map((f) => path.resolve(f))]
    for (const f of gone) {
      if (!this.docs.has(f)) continue
      this.docs.delete(f)
      this.diags.delete(f)
      this.stale.delete(f)
      this.notify('textDocument/didClose', { textDocument: { uri: toUri(f) } })
    }
    if (renamed.length && this.capabilities.workspace?.fileOperations?.didRename) this.notify('workspace/didRenameFiles', { files: renamed.map((r) => ({ oldUri: toUri(r.from), newUri: toUri(r.to) })) })
    const created = [...renamed.map((r) => r.to), ...(o.created ?? []).map((f) => path.resolve(f))]
    if (created.length && this.capabilities.workspace?.fileOperations?.didCreate) this.notify('workspace/didCreateFiles', { files: created.map((f) => ({ uri: toUri(f) })) })
    if ((o.deleted ?? []).length && this.capabilities.workspace?.fileOperations?.didDelete) this.notify('workspace/didDeleteFiles', { files: o.deleted!.map((f) => ({ uri: toUri(path.resolve(f)) })) })
    const changes = [...created.map((f) => ({ uri: toUri(f), type: 1 })), ...gone.map((f) => ({ uri: toUri(f), type: 3 }))]
    if (changes.length) this.notify('workspace/didChangeWatchedFiles', { changes })
    if (o.changed?.length) this.filesChanged(o.changed.filter((f) => fs.existsSync(f)))
  }

  /** BL-072d: import/reference updates the server wants before files are moved (null: it doesn't support this) */
  /** the edits a move needs (null: none needed), or false when the server can't tell */
  async willRenameFiles(moves: Array<{ from: string; to: string }>, signal?: AbortSignal, probe?: string): Promise<LspWorkspaceEdit | null | false> {
    await this.start()
    if (!this.capabilities.workspace?.fileOperations?.willRename) return false
    // the project must know the file before it can say who imports it
    const known = probe ?? moves[0]?.from
    if (known && fs.existsSync(known) && fs.statSync(known).isFile()) await this.ready(known, signal)
    return this.request<LspWorkspaceEdit | null>('workspace/willRenameFiles', { files: moves.map((m) => ({ oldUri: toUri(path.resolve(m.from)), newUri: toUri(path.resolve(m.to)) })) }, undefined, signal)
  }

  isOpen(abs: string) { return this.docs.has(path.resolve(abs)) }

  /**
   * diagnostics for files, after the server has looked at their current text. Push servers publish when they are
   * done; we wait for a publish per file (or `timeoutMs`), then `settleMs` more for late follow-ups.
   */
  async diagnostics(files: string[], o: { timeoutMs?: number; settleMs?: number; staleMs?: number; signal?: AbortSignal } = {}): Promise<{ results: Map<string, LspDiagnostic[]>; missing: string[] }> {
    const abs = files.map((f) => path.resolve(f))
    for (const f of abs) this.sync(f)
    const results = new Map<string, LspDiagnostic[]>()
    // servers with pull diagnostics answer directly
    if (this.capabilities.diagnosticProvider) {
      const missing: string[] = []
      for (const f of abs) {
        try {
          const r = await this.request('textDocument/diagnostic', { textDocument: { uri: toUri(f) } }, o.timeoutMs ?? 15_000, o.signal)
          if (r?.kind === 'full') { results.set(f, r.items ?? []); continue }
        } catch {}
        const pushed = this.diags.get(f)
        if (pushed) results.set(f, pushed.diagnostics)
        else missing.push(f)
      }
      if (!missing.length) return { results, missing }
      abs.splice(0, abs.length, ...missing)
    }
    const start = Date.now()
    const deadline = start + (o.timeoutMs ?? 15_000)
    const settle = o.settleMs ?? 350
    // a changed file whose server stays quiet keeps its previous result after this grace period
    const staleUntil = Math.min(deadline, start + (o.staleMs ?? 1_500))
    const have = () => abs.every((f) => this.diags.has(f) && (!this.stale.has(f) || Date.now() >= staleUntil))
    const next = () => (abs.some((f) => this.stale.has(f)) && Date.now() < staleUntil ? staleUntil : deadline) - Date.now()
    const wait = (ms: number) => new Promise<void>((resolve) => {
      const done = () => { clearTimeout(t); this.diagWaiters.delete(done); resolve() }
      const t = setTimeout(done, Math.max(0, ms))
      this.diagWaiters.add(done)
      o.signal?.addEventListener('abort', done, { once: true })
    })
    while (!have() && Date.now() < deadline && !this.exited && !o.signal?.aborted) await wait(next())
    // settle: keep waiting while publishes keep coming (some servers send syntax first, then types)
    let seq = this.diagSeq
    while (Date.now() < deadline && !this.exited && !o.signal?.aborted) {
      await new Promise((r) => setTimeout(r, settle))
      if (this.diagSeq === seq) break
      seq = this.diagSeq
    }
    const missing: string[] = []
    for (const f of abs) {
      const d = this.diags.get(f)
      if (d) results.set(f, d.diagnostics)
      else missing.push(f)
    }
    return { results, missing }
  }

  /**
   * Cross-file questions asked right after a file is opened can get answers from a half-loaded project
   * (typescript-language-server loads the tsconfig project in the background and answers with just the open
   * file meanwhile). Servers publish a file's diagnostics once its project is checked, so wait for that first.
   */
  private async ready(abs: string, signal?: AbortSignal) {
    const file = path.resolve(abs)
    const fresh = this.sync(file) || !this.warm.has(file)
    if (!fresh) return
    if (!this.capabilities.diagnosticProvider) await this.diagnostics([file], { timeoutMs: this.o.readyTimeoutMs ?? 10_000, settleMs: 50, signal })
    this.warm.add(file)
  }

  async references(abs: string, pos: LspPosition, includeDeclaration: boolean, signal?: AbortSignal): Promise<LspLocation[]> {
    await this.ready(abs, signal)
    const r = await this.request<LspLocation[] | null>('textDocument/references', { textDocument: { uri: toUri(abs) }, position: pos, context: { includeDeclaration } }, undefined, signal)
    return r ?? []
  }

  async rename(abs: string, pos: LspPosition, newName: string, signal?: AbortSignal): Promise<LspWorkspaceEdit | null> {
    await this.ready(abs, signal)
    if (this.capabilities.renameProvider?.prepareProvider) {
      const prep = await this.request('textDocument/prepareRename', { textDocument: { uri: toUri(abs) }, position: pos }, undefined, signal).catch((e: Error) => { throw new Error(`can't rename here: ${e.message.replace(/^[^:]+: /, '')}`) })
      if (prep === null) throw new Error("can't rename here: the language server found no symbol at this position")
    }
    return this.request<LspWorkspaceEdit | null>('textDocument/rename', { textDocument: { uri: toUri(abs) }, position: pos, newName }, undefined, signal)
  }

  /** BL-072b: where the symbol at `pos` is defined (or its type / implementations); LocationLinks become Locations */
  async definition(abs: string, pos: LspPosition, kind: 'definition' | 'typeDefinition' | 'implementation' = 'definition', signal?: AbortSignal): Promise<LspLocation[]> {
    await this.ready(abs, signal)
    const r = await this.request<any>(`textDocument/${kind}`, { textDocument: { uri: toUri(abs) }, position: pos }, undefined, signal)
    return normalizeLocations(r)
  }

  /** BL-072b: the server's hover text (type signature + docs) at `pos`, as markdown / plain text; '' when none */
  async hover(abs: string, pos: LspPosition, signal?: AbortSignal): Promise<string> {
    await this.ready(abs, signal)
    const r = await this.request<any>('textDocument/hover', { textDocument: { uri: toUri(abs) }, position: pos }, undefined, signal)
    return hoverText(r?.contents)
  }

  /** BL-072c: the symbols declared in a file (DocumentSymbol tree, or flat SymbolInformation turned into one) */
  async documentSymbols(abs: string, signal?: AbortSignal): Promise<LspSymbol[]> {
    this.sync(abs)
    const r = await this.request<any>('textDocument/documentSymbol', { textDocument: { uri: toUri(abs) } }, undefined, signal)
    return normalizeDocumentSymbols(r, abs)
  }

  /**
   * BL-072c: project-wide symbol search. Some servers (typescript-language-server) only know a project once one of
   * its files is open, so `anchor` (a file of that language) is opened and its project loaded first.
   */
  async workspaceSymbols(query: string, anchor?: string, signal?: AbortSignal): Promise<LspWorkspaceSymbol[]> {
    if (anchor) await this.ready(anchor, signal)
    const r = await this.request<any>('workspace/symbol', { query }, undefined, signal)
    return normalizeWorkspaceSymbols(r)
  }

  /** BL-072b: the last diagnostics the server published for a file (no waiting; undefined when none yet) */
  cachedDiagnostics(abs: string): LspDiagnostic[] | undefined {
    return this.diags.get(path.resolve(abs))?.diagnostics
  }

  /** stop the server politely, then kill it */
  async stop() {
    if (!this.child || this.exited) return
    const child = this.child
    try {
      await this.request('shutdown', null, 2_000)
      this.notify('exit', null)
    } catch {}
    await new Promise<void>((resolve) => {
      if (this.exited) return resolve()
      const t = setTimeout(() => { try { child.kill('SIGKILL') } catch {} ; resolve() }, 1_500)
      child.once('exit', () => { clearTimeout(t); resolve() })
    })
  }

  /** synchronous last resort (process exit) */
  kill() {
    try { if (!this.exited) this.child?.kill() } catch {}
  }
}

/** Location | Location[] | LocationLink[] | null → Location[] (links use their target selection range) */
export function normalizeLocations(r: unknown): LspLocation[] {
  const list = Array.isArray(r) ? r : r ? [r] : []
  const out: LspLocation[] = []
  for (const x of list as any[]) {
    if (x && typeof x.targetUri === 'string') out.push({ uri: x.targetUri, range: x.targetSelectionRange ?? x.targetRange })
    else if (x && typeof x.uri === 'string' && x.range) out.push({ uri: x.uri, range: x.range })
  }
  return out
}

/** BL-072c: one declaration as the language server reports it (0-based LSP ranges) */
export interface LspSymbol {
  name: string
  kind: number
  detail?: string
  range: LspRange
  /** the name's own range (DocumentSymbol.selectionRange; the whole range for SymbolInformation) */
  selectionRange: LspRange
  children: LspSymbol[]
}
export interface LspWorkspaceSymbol { name: string; kind: number; uri: string; range?: LspRange; container?: string }

/** LSP SymbolKind numbers → short words */
export const LSP_SYMBOL_KINDS: Record<number, string> = {
  1: 'file', 2: 'module', 3: 'namespace', 4: 'package', 5: 'class', 6: 'method', 7: 'property', 8: 'field', 9: 'constructor',
  10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 15: 'string', 16: 'number', 17: 'boolean',
  18: 'array', 19: 'object', 20: 'key', 21: 'null', 22: 'enum member', 23: 'struct', 24: 'event', 25: 'operator', 26: 'type parameter',
}
export const symbolKindName = (k: number) => LSP_SYMBOL_KINDS[k] ?? 'symbol'

const validRange = (r: any): r is LspRange => !!r && typeof r.start?.line === 'number' && typeof r.end?.line === 'number'
const contains = (outer: LspRange, inner: LspRange) =>
  (outer.start.line < inner.start.line || (outer.start.line === inner.start.line && outer.start.character <= inner.start.character)) &&
  (outer.end.line > inner.end.line || (outer.end.line === inner.end.line && outer.end.character >= inner.end.character))

/**
 * DocumentSymbol[] → tree as is; SymbolInformation[] (flat, with containerName) → nested by range containment.
 * Entries for other files (some servers include them) and malformed ones are dropped; siblings are sorted by position.
 */
export function normalizeDocumentSymbols(r: unknown, abs?: string): LspSymbol[] {
  const list = Array.isArray(r) ? r : []
  const byPos = (a: LspSymbol, b: LspSymbol) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character
  if (list.some((x: any) => x && x.location)) {
    const self = abs ? path.resolve(abs) : undefined
    const flat: LspSymbol[] = []
    for (const x of list as any[]) {
      if (!x || typeof x.name !== 'string' || !validRange(x.location?.range)) continue
      if (self && typeof x.location.uri === 'string' && path.resolve(fromUri(x.location.uri)) !== self) continue
      flat.push({ name: x.name, kind: Number(x.kind) || 0, range: x.location.range, selectionRange: x.location.range, children: [] })
    }
    // biggest first, so each symbol's parent is already placed
    flat.sort((a, b) => byPos(a, b) || b.range.end.line - a.range.end.line)
    const roots: LspSymbol[] = []
    const stack: LspSymbol[] = []
    for (const s of flat) {
      while (stack.length && !contains(stack[stack.length - 1]!.range, s.range)) stack.pop()
      ;(stack.length ? stack[stack.length - 1]!.children : roots).push(s)
      stack.push(s)
    }
    return roots
  }
  const walk = (xs: any[], depth: number): LspSymbol[] => {
    if (depth > 32) return []
    const out: LspSymbol[] = []
    for (const x of xs) {
      if (!x || typeof x.name !== 'string' || !validRange(x.range)) continue
      out.push({
        name: x.name,
        kind: Number(x.kind) || 0,
        ...(typeof x.detail === 'string' && x.detail.trim() ? { detail: x.detail.trim() } : {}),
        range: x.range,
        selectionRange: validRange(x.selectionRange) ? x.selectionRange : x.range,
        children: Array.isArray(x.children) ? walk(x.children, depth + 1) : [],
      })
    }
    return out.sort(byPos)
  }
  return walk(list, 0)
}

/** SymbolInformation[] | WorkspaceSymbol[] (location may lack a range) → one shape */
export function normalizeWorkspaceSymbols(r: unknown): LspWorkspaceSymbol[] {
  const out: LspWorkspaceSymbol[] = []
  for (const x of (Array.isArray(r) ? r : []) as any[]) {
    if (!x || typeof x.name !== 'string' || typeof x.location?.uri !== 'string') continue
    out.push({
      name: x.name,
      kind: Number(x.kind) || 0,
      uri: x.location.uri,
      ...(validRange(x.location.range) ? { range: x.location.range } : {}),
      ...(typeof x.containerName === 'string' && x.containerName ? { container: x.containerName } : {}),
    })
  }
  return out
}

/** MarkupContent | MarkedString | MarkedString[] → text (code blocks fenced with their language) */
export function hoverText(c: unknown): string {
  if (!c) return ''
  if (typeof c === 'string') return c.trim()
  if (Array.isArray(c)) return c.map(hoverText).filter(Boolean).join('\n\n')
  const o = c as { kind?: string; value?: string; language?: string }
  if (typeof o.value !== 'string') return ''
  if (o.language) return o.value.trim() ? `\`\`\`${o.language}\n${o.value.trim()}\n\`\`\`` : ''
  return o.value.trim()
}

/** BL-256: stderr lines that carry no message: stack frames, the Node footer, bare brackets, caret markers, `throw err;`, indented `key: value` dumps */
const NOISE = [/^\s+at\s/, /^Node\.js v\d/, /^[\s{}[\]();,]*$/, /^\s*\^+\s*$/, /^\s*throw\s+\w+;?\s*$/, /^node:internal\//, /^\s+(code|requireStack|errno|syscall|path|spawnargs|cause): /]
const ERRORISH = /(\b\w*(?:Error|Exception)\b|\b(?:error|cannot|can't|not found|no such|enoent|eacces|eperm|permission denied|failed|panic(?:ked)?|fatal|traceback|exception|unknown option|invalid)\b)/i

/** BL-256: one short line saying why a server died: the first error-looking line, else the last meaningful ones */
export function lspStderrSummary(tail: string, max = 300): string {
  const lines = tail.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l && !NOISE.some((r) => r.test(l)))
  if (!lines.length) return ''
  // Python prints the exception last ("Traceback…" first); Node and most others print it first
  const hits = lines.filter((l) => ERRORISH.test(l) && !/^traceback\b/i.test(l))
  const pick = lines.some((l) => /^traceback\b/i.test(l)) && hits.length ? hits[hits.length - 1]! : hits[0] ?? lines.slice(-3).join(' ')
  const one = pick.trim().replace(/\s+/g, ' ')
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

/** BL-256: the last 40 stderr lines (at most 4,000 characters), trimmed */
export function lspStderrLog(tail: string): string {
  const lines = tail.replace(/\s+$/, '').split(/\r?\n/)
  const out = lines.slice(-40).join('\n')
  return out.length > 4000 ? out.slice(-4000) : out.replace(/^\s*\n/, '')
}
