/**
 * BL-070c: the repo map's link graph (import + reference edges) and PageRank, kept free of the rest of core so the
 * parse worker (`parse-worker.ts`) can build them off the main thread for big repos. The input is a compact,
 * structured-clone-friendly form of the parsed files (one `\0`-joined string per file instead of arrays of names).
 */
import type { CodeLang } from './lang'
import { buildIndex, resolveImport } from './imports'
import type { RepoFile } from './parse'

export interface Graph {
  key: string
  paths: string[]
  /** out-edges: from → [to, weight] */
  out: Array<Array<[number, number]>>
  inbound: number[]
  /** per file: symbol name → number of other files that use it */
  refs: Array<Map<string, number>>
  /** BL-071: import-only out-edges (file → files it imports) */
  imports: number[][]
  /** BL-071: reference out-edges with the first linking name (file → file it uses a name from) */
  refVia: Array<Map<number, string>>
  edges: number
}

export interface ManifestInfo {
  packages: Map<string, { dir: string; entry?: string }>
  goModules: Array<{ module: string; dir: string }>
}

/** what the graph needs per file, packed: lists are `\0`-joined strings (cheap to copy into a worker) */
export interface GraphInput {
  key: string
  paths: string[]
  langs: CodeLang[]
  imports: string[]
  /** public names that link files (see `linkName`) */
  names: string[]
  idents: string[]
  extra: ManifestInfo
}

const SEP = '\0'
const unpack = (s: string) => (s ? s.split(SEP) : [])

/** names too generic to link files by */
const COMMON = new Set(['get', 'set', 'run', 'main', 'init', 'new', 'test', 'data', 'value', 'name', 'type', 'id', 'key', 'map', 'list', 'item', 'items', 'result', 'error', 'self', 'this', 'from', 'default', 'index', 'start', 'stop', 'close', 'open', 'read', 'write', 'load', 'save', 'update', 'create', 'delete', 'remove', 'add', 'string', 'number', 'object', 'String', 'Object', 'Error', 'Promise', 'options', 'config', 'ctx', 'props', 'state', 'args', 'path', 'file', 'text', 'size', 'length', 'node', 'next', 'call', 'apply', 'toString', 'constructor', '__init__', 'New', 'Run', 'String'])

/** names of `f` other files can link to: only public names (a test's local `now` must not pull every file that says
 * `now`); methods are left out too (`status`, `clear`, `push` collide across unrelated classes). Go `T.Method` and
 * C++ `A::b` are keyed by the last segment. */
function linkNames(f: RepoFile): string[] {
  const out: string[] = []
  for (const s of f.symbols) {
    if (!s.exported || s.kind === 'method') continue
    const name = s.name.split(/::|\.|: /).pop()!.replace(/^~/, '')
    if (name.length < 3 || COMMON.has(name)) continue
    out.push(name)
  }
  return out
}

/** packed lists per parsed file: a file record never changes (a re-parse makes a new one), so packing is done once */
const packed = new WeakMap<RepoFile, { imports: string; names: string; idents: string }>()

/** The graph input for `files`; `pause` (if given) is awaited every 1,000 files so a big repo doesn't block the loop. */
export async function graphInput(files: RepoFile[], extra: ManifestInfo, key: string, pause?: () => Promise<void>): Promise<GraphInput> {
  const n = files.length
  const input: GraphInput = { key, paths: new Array(n), langs: new Array(n), imports: new Array(n), names: new Array(n), idents: new Array(n), extra }
  for (let i = 0; i < n; i++) {
    const f = files[i]!
    let p = packed.get(f)
    if (!p) packed.set(f, (p = { imports: f.imports.join(SEP), names: linkNames(f).join(SEP), idents: f.idents.join(SEP) }))
    input.paths[i] = f.path
    input.langs[i] = f.lang
    input.imports[i] = p.imports
    input.names[i] = p.names
    input.idents[i] = p.idents
    if (pause && i % 1000 === 999) await pause()
  }
  return input
}

/**
 * A graph as a few flat arrays and strings (what a worker sends back): copying it is a handful of memcpys instead
 * of hundreds of thousands of small arrays and maps, so receiving it doesn't stall the main thread.
 */
export interface PackedGraph {
  key: string
  paths: string[]
  edges: number
  inbound: Int32Array
  /** CSR out-edges: file i's edges are outTo/outW[outAt[i] .. outAt[i+1]) */
  outAt: Int32Array
  outTo: Int32Array
  outW: Float64Array
  impAt: Int32Array
  impTo: Int32Array
  /** per file: `name\0count\0…` */
  refs: string[]
  /** per file: `file\0name\0…` */
  refVia: string[]
}

export function packGraph(g: Graph): PackedGraph {
  const n = g.paths.length
  const outAt = new Int32Array(n + 1)
  const impAt = new Int32Array(n + 1)
  let e = 0
  let m = 0
  for (let i = 0; i < n; i++) {
    outAt[i] = e
    impAt[i] = m
    e += g.out[i]!.length
    m += g.imports[i]!.length
  }
  outAt[n] = e
  impAt[n] = m
  const outTo = new Int32Array(e)
  const outW = new Float64Array(e)
  const impTo = new Int32Array(m)
  const refs: string[] = new Array(n)
  const refVia: string[] = new Array(n)
  for (let i = 0; i < n; i++) {
    let k = outAt[i]!
    for (const [j, w] of g.out[i]!) (outTo[k] = j), (outW[k++] = w)
    impTo.set(g.imports[i]!, impAt[i]!)
    const r: string[] = []
    for (const [name, c] of g.refs[i]!) r.push(name, String(c))
    refs[i] = r.join(SEP)
    const v: string[] = []
    for (const [j, name] of g.refVia[i]!) v.push(String(j), name)
    refVia[i] = v.join(SEP)
  }
  return { key: g.key, paths: g.paths, edges: g.edges, inbound: Int32Array.from(g.inbound), outAt, outTo, outW, impAt, impTo, refs, refVia }
}

/** the transferable buffers of a packed graph */
export const packedBuffers = (p: PackedGraph) => [p.inbound, p.outAt, p.outTo, p.outW, p.impAt, p.impTo].map((a) => a.buffer as ArrayBuffer)

/** back to the `Graph` the tools use; `pause` is awaited every 1,000 files */
export async function unpackGraph(p: PackedGraph, pause?: () => Promise<void>): Promise<Graph> {
  const n = p.paths.length
  const out: Graph['out'] = new Array(n)
  const imports: Graph['imports'] = new Array(n)
  const refs: Graph['refs'] = new Array(n)
  const refVia: Graph['refVia'] = new Array(n)
  for (let i = 0; i < n; i++) {
    const es: Array<[number, number]> = []
    for (let k = p.outAt[i]!; k < p.outAt[i + 1]!; k++) es.push([p.outTo[k]!, p.outW[k]!])
    out[i] = es
    imports[i] = Array.from(p.impTo.subarray(p.impAt[i]!, p.impAt[i + 1]!))
    const r = new Map<string, number>()
    const rs = unpack(p.refs[i]!)
    for (let k = 0; k < rs.length; k += 2) r.set(rs[k]!, Number(rs[k + 1]))
    refs[i] = r
    const v = new Map<number, string>()
    const vs = unpack(p.refVia[i]!)
    for (let k = 0; k < vs.length; k += 2) v.set(Number(vs[k]), vs[k + 1]!)
    refVia[i] = v
    if (pause && i % 1000 === 999) await pause()
  }
  return { key: p.key, paths: p.paths, out, inbound: Array.from(p.inbound), refs, imports, refVia, edges: p.edges }
}

export function buildGraph(input: GraphInput): Graph {
  const { key, paths } = input
  const n = paths.length
  const idx = buildIndex(paths, input.extra)
  const pos = new Map(paths.map((p, i) => [p, i]))
  const weights: Array<Map<number, number>> = Array.from({ length: n }, () => new Map())
  const addEdge = (a: number, b: number, w: number) => {
    if (a === b) return
    weights[a]!.set(b, (weights[a]!.get(b) ?? 0) + w)
  }
  // imports
  const imports: number[][] = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i++) {
    for (const spec of unpack(input.imports[i]!)) {
      const hits = resolveImport(spec, paths[i]!, input.langs[i]!, idx)
      for (const h of hits) {
        const j = pos.get(h)
        if (j === undefined) continue
        addEdge(i, j, 1 / hits.length)
        if (j !== i && !imports[i]!.includes(j)) imports[i]!.push(j)
      }
    }
  }
  // definitions: name → files defining it
  const defs = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    for (const name of unpack(input.names[i]!)) {
      const list = defs.get(name) ?? defs.set(name, []).get(name)!
      if (list[list.length - 1] !== i) list.push(i)
    }
  }
  const refs: Array<Map<string, number>> = Array.from({ length: n }, () => new Map())
  const refVia: Array<Map<number, string>> = Array.from({ length: n }, () => new Map())
  for (let i = 0; i < n; i++) {
    for (const id of unpack(input.idents[i]!)) {
      const where = defs.get(id)
      if (!where || where.length > 5) continue
      for (const j of where) {
        if (j === i) continue
        addEdge(i, j, 0.25 / where.length)
        if (!refVia[i]!.has(j)) refVia[i]!.set(j, id)
        refs[j]!.set(id, (refs[j]!.get(id) ?? 0) + 1)
      }
    }
  }
  let edges = 0
  const inbound = new Array<number>(n).fill(0)
  const out = weights.map((m) => {
    edges += m.size
    for (const j of m.keys()) inbound[j]!++
    return [...m.entries()]
  })
  return { key, paths, out, inbound, refs, imports, refVia, edges }
}

/** personalised PageRank (damping 0.85); dangling mass goes back through the personalisation vector.
 * `seed` (same length as n) warms a small-edit re-rank so fewer iterations suffice (BL-308). */
export function pageRank(n: number, out: Array<Array<[number, number]>>, personal?: Float64Array, iterations = 50, seed?: Float64Array): Float64Array {
  if (!n) return new Float64Array()
  const p = personal ?? new Float64Array(n).fill(1 / n)
  const totals = out.map((es) => es.reduce((s, [, w]) => s + w, 0))
  let r = seed && seed.length === n ? new Float64Array(seed) : new Float64Array(p)
  const d = 0.85
  for (let it = 0; it < iterations; it++) {
    const next = new Float64Array(n)
    let dangling = 0
    for (let i = 0; i < n; i++) {
      const t = totals[i]!
      if (!t) {
        dangling += r[i]!
        continue
      }
      for (const [j, w] of out[i]!) next[j]! += (r[i]! * w) / t
    }
    let delta = 0
    for (let i = 0; i < n; i++) {
      const v = (1 - d) * p[i]! + d * (next[i]! + dangling * p[i]!)
      delta += Math.abs(v - r[i]!)
      next[i] = v
    }
    r = next
    if (delta < 1e-9) break
  }
  return r
}

/** out-edges as CSR arrays (see `PackedGraph`) */
export interface CsrEdges {
  outAt: Int32Array
  outTo: Int32Array
  outW: Float64Array
}

export function toCsr(out: Graph['out']): CsrEdges {
  const n = out.length
  const outAt = new Int32Array(n + 1)
  let e = 0
  for (let i = 0; i < n; i++) (outAt[i] = e), (e += out[i]!.length)
  outAt[n] = e
  const outTo = new Int32Array(e)
  const outW = new Float64Array(e)
  for (let i = 0, k = 0; i < n; i++) for (const [j, w] of out[i]!) (outTo[k] = j), (outW[k++] = w)
  return { outAt, outTo, outW }
}

/** `pageRank` over CSR edges (same numbers, used by the worker) */
export function pageRankCsr(n: number, g: CsrEdges, personal?: Float64Array, iterations = 50): Float64Array {
  if (!n) return new Float64Array()
  const p = personal ?? new Float64Array(n).fill(1 / n)
  const totals = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let t = 0
    for (let k = g.outAt[i]!; k < g.outAt[i + 1]!; k++) t += g.outW[k]!
    totals[i] = t
  }
  let r = new Float64Array(p)
  const d = 0.85
  for (let it = 0; it < iterations; it++) {
    const next = new Float64Array(n)
    let dangling = 0
    for (let i = 0; i < n; i++) {
      const t = totals[i]!
      if (!t) {
        dangling += r[i]!
        continue
      }
      for (let k = g.outAt[i]!; k < g.outAt[i + 1]!; k++) next[g.outTo[k]!]! += (r[i]! * g.outW[k]!) / t
    }
    let delta = 0
    for (let i = 0; i < n; i++) {
      const v = (1 - d) * p[i]! + d * (next[i]! + dangling * p[i]!)
      delta += Math.abs(v - r[i]!)
      next[i] = v
    }
    r = next
    if (delta < 1e-9) break
  }
  return r
}

/** a graph job for a worker: build the graph, or rank the graph it built last (by key; `out` is sent when it lacks it) */
export type GraphJob =
  | { id: number; type: 'graph'; input: GraphInput }
  | { id: number; type: 'rank'; key: string; n: number; personal?: Float64Array; edges?: CsrEdges }

export type GraphReply =
  | { id: number; type: 'graph'; graph: PackedGraph; ms: number }
  | { id: number; type: 'rank'; ranks?: Float64Array; missing?: true; ms: number }
  | { id: number; type: 'error'; error: string }

/** worker side: keeps the out-edges of the last built (or sent) graph so ranking it again sends only a vector */
let held: { key: string; edges: CsrEdges } | undefined
export function runGraphJob(job: GraphJob): GraphReply {
  const t0 = performance.now()
  try {
    if (job.type === 'graph') {
      const graph = packGraph(buildGraph(job.input))
      // the reply hands these buffers over, so keep copies for ranking
      held = { key: graph.key, edges: { outAt: graph.outAt.slice(), outTo: graph.outTo.slice(), outW: graph.outW.slice() } }
      return { id: job.id, type: 'graph', graph, ms: Math.round(performance.now() - t0) }
    }
    if (job.edges) held = { key: job.key, edges: job.edges }
    if (held?.key !== job.key) return { id: job.id, type: 'rank', missing: true, ms: 0 }
    const ranks = pageRankCsr(job.n, held.edges, job.personal)
    return { id: job.id, type: 'rank', ranks, ms: Math.round(performance.now() - t0) }
  } catch (e: any) {
    return { id: job.id, type: 'error', error: String(e?.message ?? e) }
  }
}
