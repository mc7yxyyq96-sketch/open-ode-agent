/**
 * Offline, zero-dependency Mermaid diagram parser & SVG layout engine (`flowchart`/`graph` + `sequenceDiagram`).
 * Uses CSS theme tokens only (`var(--surface-2)`, `var(--border-strong)`, `var(--text-1)`, `var(--accent)`) and never
 * fetches external scripts or CDNs. Unsupported diagram types return `null` so `<MermaidBlock>` falls back to `<CodeBlock>`.
 */

export type NodeShape = 'rect' | 'round' | 'stadium' | 'diamond' | 'circle' | 'subroutine'
export type FlowDir = 'TD' | 'BT' | 'LR' | 'RL'

export interface FlowNode {
  id: string
  label: string
  shape: NodeShape
  x: number
  y: number
  w: number
  h: number
}

export interface FlowEdge {
  from: string
  to: string
  label?: string
  style: 'solid' | 'dotted' | 'thick'
  arrow: boolean
}

export interface FlowDiagram {
  kind: 'flowchart'
  dir: FlowDir
  width: number
  height: number
  nodes: FlowNode[]
  edges: Array<FlowEdge & { points: [number, number, number, number] }>
}

export interface SeqMessage {
  fromIdx: number
  toIdx: number
  text: string
  dashed: boolean
  y: number
}

export interface SeqNote {
  fromIdx: number
  toIdx: number
  text: string
  y: number
}

export interface SequenceDiagram {
  kind: 'sequence'
  width: number
  height: number
  actors: Array<{ id: string; label: string; x: number }>
  messages: SeqMessage[]
  notes: SeqNote[]
}

export type ParsedMermaid = FlowDiagram | SequenceDiagram

const textWidth = (s: string): number => {
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e7f ? 13.5 : 7.4
  return Math.ceil(w)
}

function unquote(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1)
  return t
}

function parseNodeToken(raw: string, map: Map<string, { label: string; shape: NodeShape }>): string | null {
  const s = raw.trim()
  if (!s) return null
  const patterns: Array<[RegExp, NodeShape]> = [
    [/^([A-Za-z0-9_.-]+)\(\[([\s\S]+)\]\)$/, 'stadium'],
    [/^([A-Za-z0-9_.-]+)\[\[([\s\S]+)\]\]$/, 'subroutine'],
    [/^([A-Za-z0-9_.-]+)\(\(([\s\S]+)\)\)$/, 'circle'],
    [/^([A-Za-z0-9_.-]+)\{([\s\S]+)\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)\(([\s\S]+)\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\[([\s\S]+)\]$/, 'rect'],
  ]
  for (const [re, shape] of patterns) {
    const m = re.exec(s)
    if (m) {
      const id = m[1]!
      map.set(id, { label: unquote(m[2]!), shape })
      return id
    }
  }
  if (/^[A-Za-z0-9_.-]+$/.test(s)) {
    if (!map.has(s)) map.set(s, { label: s, shape: 'rect' })
    return s
  }
  return null
}

const EDGE_RE =
  /^(.*?)\s*(-\.-\s*([^>|]+?)\s*\.->|-\.->|==\s*([^>=]+?)\s*==>|==>|---\s*\|([^|]+)\||-->\s*\|([^|]+)\||--\s*([^>-]+?)\s*-->|-->|---)\s*(.*)$/

function parseFlow(lines: string[], header: string): FlowDiagram | null {
  const dm = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\b/i.exec(header)
  if (!dm) return null
  const rawDir = (dm[1] ?? 'TD').toUpperCase()
  const dir: FlowDir = rawDir === 'TB' ? 'TD' : (rawDir as FlowDir)
  const nodeMap = new Map<string, { label: string; shape: NodeShape }>()
  const rawEdges: FlowEdge[] = []

  for (const rawLine of lines) {
    const line = rawLine.replace(/%%.*$/, '').trim().replace(/;$/, '')
    if (!line || /^(?:subgraph|end|style|classDef|class|click|linkStyle|direction)\b/i.test(line)) continue
    let rest = line
    let matched = false
    let prevId: string | null = null
    while (rest) {
      const m = EDGE_RE.exec(rest)
      if (!m) break
      matched = true
      const lhs = m[1]!.trim()
      const op = m[2]!
      const lbl = (m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7] ?? '').trim()
      const rhs = m[8]!.trim()
      const fromId = prevId ?? parseNodeToken(lhs, nodeMap)
      const nextEdge = EDGE_RE.exec(rhs)
      const rhsNodeToken = nextEdge ? nextEdge[1]!.trim() : rhs
      const toId = parseNodeToken(rhsNodeToken, nodeMap)
      if (fromId && toId) {
        const style: FlowEdge['style'] = op.includes('.') ? 'dotted' : op.includes('=') ? 'thick' : 'solid'
        const arrow = op.includes('>')
        rawEdges.push({ from: fromId, to: toId, ...(lbl ? { label: unquote(lbl) } : {}), style, arrow })
      }
      prevId = toId
      rest = nextEdge ? rhs : ''
    }
    if (!matched) parseNodeToken(line, nodeMap)
  }
  if (nodeMap.size === 0) return null

  const ids = [...nodeMap.keys()]
  const rank = new Map<string, number>(ids.map((id) => [id, 0]))
  for (let pass = 0; pass < ids.length; pass++) {
    for (const e of rawEdges) {
      if (e.from === e.to) continue
      const rFrom = rank.get(e.from) ?? 0
      const rTo = rank.get(e.to) ?? 0
      if (rTo <= rFrom) rank.set(e.to, rFrom + 1)
    }
  }
  const layers = new Map<number, string[]>()
  for (const id of ids) {
    const r = rank.get(id) ?? 0
    const arr = layers.get(r) ?? []
    arr.push(id)
    layers.set(r, arr)
  }
  const sortedRanks = [...layers.keys()].sort((a, b) => a - b)
  if (dir === 'BT' || dir === 'RL') sortedRanks.reverse()
  const horiz = dir === 'LR' || dir === 'RL'

  const dims = new Map<string, { w: number; h: number }>()
  for (const [id, info] of nodeMap) {
    const tw = Math.max(44, Math.min(240, textWidth(info.label) + 26))
    const w = info.shape === 'diamond' ? Math.round(tw * 1.28) : info.shape === 'circle' ? Math.max(46, tw) : tw
    const h = info.shape === 'diamond' ? 50 : info.shape === 'circle' ? Math.min(64, Math.max(44, Math.round(w * 0.65))) : 38
    dims.set(id, { w, h })
  }

  const PAD = 24
  const RANK_GAP = horiz ? 72 : 56
  const NODE_GAP = 26
  const layerSpan = sortedRanks.map((r) => {
    const list = layers.get(r)!
    const main = list.reduce((acc, id) => acc + (horiz ? dims.get(id)!.h : dims.get(id)!.w), 0) + Math.max(0, list.length - 1) * NODE_GAP
    const cross = Math.max(...list.map((id) => (horiz ? dims.get(id)!.w : dims.get(id)!.h)))
    return { r, list, main, cross }
  })
  const maxMain = Math.max(120, ...layerSpan.map((l) => l.main))
  const totalCross = layerSpan.reduce((acc, l) => acc + l.cross, 0) + Math.max(0, layerSpan.length - 1) * RANK_GAP

  const nodes: FlowNode[] = []
  const byId = new Map<string, FlowNode>()
  let crossCursor = PAD
  for (const l of layerSpan) {
    let mainCursor = PAD + (maxMain - l.main) / 2
    for (const id of l.list) {
      const info = nodeMap.get(id)!
      const d = dims.get(id)!
      const x = horiz ? crossCursor + (l.cross - d.w) / 2 : mainCursor
      const y = horiz ? mainCursor : crossCursor + (l.cross - d.h) / 2
      const n: FlowNode = { id, label: info.label, shape: info.shape, x, y, w: d.w, h: d.h }
      nodes.push(n)
      byId.set(id, n)
      mainCursor += (horiz ? d.h : d.w) + NODE_GAP
    }
    crossCursor += l.cross + RANK_GAP
  }

  const edges = rawEdges
    .map((e) => {
      const a = byId.get(e.from)
      const b = byId.get(e.to)
      if (!a || !b) return null
      if (horiz) {
        const forward = a.x <= b.x
        const x1 = forward ? a.x + a.w : a.x
        const x2 = forward ? b.x : b.x + b.w
        return { ...e, points: [x1, a.y + a.h / 2, x2, b.y + b.h / 2] as [number, number, number, number] }
      }
      const down = a.y <= b.y
      const y1 = down ? a.y + a.h : a.y
      const y2 = down ? b.y : b.y + b.h
      return { ...e, points: [a.x + a.w / 2, y1, b.x + b.w / 2, y2] as [number, number, number, number] }
    })
    .filter((x): x is NonNullable<typeof x> => !!x)

  return {
    kind: 'flowchart',
    dir,
    width: Math.ceil((horiz ? totalCross : maxMain) + PAD * 2),
    height: Math.ceil((horiz ? maxMain : totalCross) + PAD * 2),
    nodes,
    edges,
  }
}

function parseSequence(lines: string[]): SequenceDiagram | null {
  const actorMap = new Map<string, string>()
  const ensure = (id: string, label?: string) => {
    const clean = id.trim()
    if (!actorMap.has(clean)) actorMap.set(clean, label ? unquote(label) : clean)
    else if (label) actorMap.set(clean, unquote(label))
    return clean
  }
  const items: Array<{ kind: 'msg'; from: string; to: string; text: string; dashed: boolean } | { kind: 'note'; from: string; to: string; text: string }> = []

  for (const raw of lines) {
    const line = raw.replace(/%%.*$/, '').trim()
    if (!line || /^(?:autonumber|activate|deactivate|loop|alt|else|opt|par|and|end)\b/i.test(line)) continue
    const pm = /^(?:participant|actor)\s+([^\s]+?)(?:\s+as\s+(.+))?$/i.exec(line)
    if (pm) {
      ensure(pm[1]!, pm[2])
      continue
    }
    const nm = /^Note\s+(?:over|left of|right of)\s+([^:]+):\s*(.+)$/i.exec(line)
    if (nm) {
      const parts = nm[1]!.split(',').map((x) => ensure(x.trim()))
      items.push({ kind: 'note', from: parts[0]!, to: parts[parts.length - 1]!, text: nm[2]!.trim() })
      continue
    }
    const mm = /^([^\s-]+?)\s*(-->>|--\)|-->|->>|-\)|->)\s*([^\s:]+?)\s*:\s*(.*)$/.exec(line)
    if (mm) {
      const from = ensure(mm[1]!)
      const to = ensure(mm[3]!)
      items.push({ kind: 'msg', from, to, text: mm[4]!.trim(), dashed: mm[2]!.startsWith('--') })
    }
  }
  if (actorMap.size === 0) return null

  const actorIds = [...actorMap.keys()]
  const idxOf = (id: string) => Math.max(0, actorIds.indexOf(id))
  const COL_W = 148
  const PAD_X = 64
  const actors = actorIds.map((id, i) => ({ id, label: actorMap.get(id)!, x: PAD_X + i * COL_W }))
  let y = 70
  const messages: SeqMessage[] = []
  const notes: SeqNote[] = []
  for (const it of items) {
    if (it.kind === 'msg') {
      const fi = idxOf(it.from)
      const ti = idxOf(it.to)
      messages.push({ fromIdx: fi, toIdx: ti, text: it.text, dashed: it.dashed, y })
      y += fi === ti ? 52 : 42
    } else {
      notes.push({ fromIdx: idxOf(it.from), toIdx: idxOf(it.to), text: it.text, y })
      y += 44
    }
  }
  return {
    kind: 'sequence',
    width: Math.max(240, PAD_X * 2 + Math.max(0, actors.length - 1) * COL_W),
    height: y + 48,
    actors,
    messages,
    notes,
  }
}

export function parseMermaid(code: string): ParsedMermaid | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'))
  if (!lines.length) return null
  const head = lines[0]!
  if (/^(?:flowchart|graph)\b/i.test(head)) return parseFlow(lines.slice(1), head)
  if (/^sequenceDiagram\b/i.test(head)) return parseSequence(lines.slice(1))
  return null
}
