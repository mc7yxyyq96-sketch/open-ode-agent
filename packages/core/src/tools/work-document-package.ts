import path from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { SaxesParser } from 'saxes'

export class DocumentError extends Error {}
export function requireDoc(value: unknown, reason = 'Invalid or unsupported Office document.'): asserts value {
  if (!value) throw new DocumentError(reason)
}

const MiB = 1024 * 1024
const overflow = 'Office package exceeds safe extraction limits.'
const unsafe = 'External resources, macros, embedded objects and active Office content are unsupported.'

interface Part { pos: number; packed: number; length: number; crc: number; deflated: boolean }

/** ZIP32 only. Parts never become filesystem paths. Match each local record to
 * its central entry and cap the actual inflater output before parsing any XML. */
function directory(bytes: Buffer) {
  const entries = new Map<string, Part>()
  const names = new Set<string>()
  const ranges: [number, number][] = []
  let end = bytes.length - 22
  const min = Math.max(0, end - 0xffff)
  while (end >= min && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--
  requireDoc(end >= min && bytes.readUInt32LE(end + 4) === 0)
  const count = bytes.readUInt16LE(end + 10)
  const start = bytes.readUInt32LE(end + 16)
  requireDoc(count && count <= 1024 && count === bytes.readUInt16LE(end + 8) && start + bytes.readUInt32LE(end + 12) === end, overflow)
  let pos = start, total = 0
  for (let i = 0; i < count; i++) {
    requireDoc(pos + 46 <= end && bytes.readUInt32LE(pos) === 0x02014b50)
    const flags = bytes.readUInt16LE(pos + 8)
    const method = bytes.readUInt16LE(pos + 10)
    const crc = bytes.readUInt32LE(pos + 16)
    const packed = bytes.readUInt32LE(pos + 20)
    const length = bytes.readUInt32LE(pos + 24)
    const n = bytes.readUInt16LE(pos + 28)
    const local = bytes.readUInt32LE(pos + 42)
    const kind = bytes.readUInt16LE(pos + 40) & 0xf000
    requireDoc(!(flags & ~0x80e) && (method === 8 || (method === 0 && packed === length)) && bytes.readUInt16LE(pos + 34) === 0)
    requireDoc(!kind || kind === 0x8000 || kind === 0x4000)
    requireDoc(n > 0 && n <= 512 && pos + 46 + n <= end)
    const raw = bytes.subarray(pos + 46, pos + 46 + n)
    const name = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    const canonical = name.normalize('NFC').toLowerCase()
    requireDoc(!names.has(canonical) && !/[\\:%?#\p{Cc}\p{Cf}]/u.test(name) &&
      name.replace(/\/$/, '').split('/').every(p => p && p !== '.' && p !== '..'))
    names.add(canonical)
    // Printer setup is binary metadata generated even by empty PowerPoint decks.
    // Ignore it without inflating it. Reject other binary objects and macro paths.
    requireDoc(/^(?:word|xl|ppt)\/printerSettings\/printerSettings\d+\.bin$/i.test(name) ||
      !/(?:vbaproject|vbadata|\.bin$|(?:^|\/)(?:embeddings|activex|externallinks|macrosheets|dialogsheets)\/)/i.test(name), unsafe)
    requireDoc(local + 30 + n <= start && bytes.readUInt32LE(local) === 0x04034b50 && bytes.readUInt16LE(local + 6) === flags &&
      bytes.readUInt16LE(local + 8) === method && bytes.readUInt16LE(local + 26) === n && bytes.subarray(local + 30, local + 30 + n).equals(raw))
    const body = local + 30 + n + bytes.readUInt16LE(local + 28)
    requireDoc(body + packed <= start)
    const checkSizes = (p: number) => p + 12 <= start && bytes.readUInt32LE(p) === crc &&
      bytes.readUInt32LE(p + 4) === packed && bytes.readUInt32LE(p + 8) === length
    let last = body + packed
    if (flags & 8) {
      if (last + 4 <= start && bytes.readUInt32LE(last) === 0x08074b50) last += 4
      requireDoc(checkSizes(last))
      last += 12
    } else requireDoc(checkSizes(local + 14))
    ranges.push([local, last])
    total += length
    requireDoc(length <= 8 * MiB && total <= 32 * MiB, overflow)
    entries.set(name, { pos: body, packed, length, crc, deflated: method === 8 })
    pos += 46 + n + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32)
  }
  requireDoc(pos === end)
  ranges.sort((a, b) => a[0] - b[0])
  for (let i = 0; i < ranges.length; i++) requireDoc(ranges[i][0] === (i ? ranges[i - 1][1] : 0))
  requireDoc(ranges.at(-1)?.[1] === start)
  return entries
}

export interface XmlReader {
  open?: (local: string, attrs: Record<string, string>) => void
  close?: (local: string) => void
  text?: (value: string) => void
}

function xml(data: Buffer, root: string, reader: XmlReader) {
  const content = new TextDecoder('utf-8', { fatal: true }).decode(data)
  requireDoc(!/<!DOCTYPE|<!ENTITY/i.test(content), unsafe)
  const parser = new SaxesParser({ xmlns: false })
  let depth = 0, nodes = 0
  const local = (name: string) => name.slice(name.lastIndexOf(':') + 1)
  parser.on('opentag', tag => {
    requireDoc(++depth <= 96 && ++nodes <= 400_000 && Object.keys(tag.attributes).length <= 256, overflow)
    const name = local(tag.name)
    if (depth === 1) requireDoc(name === root)
    reader.open?.(name, tag.attributes)
  })
  parser.on('closetag', tag => {
    reader.close?.(local(tag.name))
    depth--
  })
  parser.on('doctype', () => { throw new DocumentError(unsafe) })
  parser.on('processinginstruction', () => { throw new DocumentError(unsafe) })
  if (reader.text) {
    parser.on('text', reader.text)
    parser.on('cdata', reader.text)
  }
  parser.write(content).close()
}

export function officeParts(bytes: Buffer, main: string) {
  try {
    const entries = directory(bytes)
    const visited = new Set<string>()
    const relationships = new Map<string, Map<string, string>>()
    const read = (name: string, root: string, reader: XmlReader) => {
      try {
        const part = entries.get(name)
        requireDoc(part && !visited.has(name))
        visited.add(name)
        const raw = bytes.subarray(part.pos, part.pos + part.packed)
        const data = part.deflated ? inflateRawSync(raw, { maxOutputLength: part.length || 1 }) : raw
        requireDoc(data.length === part.length && crc32(data) === part.crc)
        xml(data, root, reader)
      } catch (e) {
        if (e instanceof DocumentError) throw e
        throw new DocumentError('Invalid or corrupt Office XML.')
      }
    }
    read('[Content_Types].xml', 'Types', {
      open(_, a) {
        requireDoc(!/macroenabled|vba|activex|oleobject|externallink|macrosheet/i.test(a.ContentType ?? ''), unsafe)
      },
    })
    for (const name of entries.keys()) {
      if (!/\.rels$/i.test(name)) continue
      const refs = new Map<string, string>()
      const base = path.posix.dirname(path.posix.dirname(name))
      read(name, 'Relationships', {
        open(local, a) {
          if (local === 'Relationships') return
          requireDoc(local === 'Relationship' && a.Id && !refs.has(a.Id) && a.Target)
          requireDoc((!a.TargetMode || a.TargetMode === 'Internal') && !/^(?:[a-z][\w+.-]*:|\/\/)|[\\\p{Cc}]/iu.test(a.Target) &&
            !/vbaproject|activex|oleobject|externallink|macrosheet/i.test(a.Type ?? ''), unsafe)
          const target = path.posix.normalize(a.Target.startsWith('/') ? a.Target.slice(1) : path.posix.join(base, a.Target))
          requireDoc(target !== '..' && !target.startsWith('../'), unsafe)
          refs.set(a.Id, target)
        },
      })
      relationships.set(name, refs)
    }
    requireDoc(entries.has(main) && [...(relationships.get('_rels/.rels')?.values() ?? [])].includes(main))
    const relFile = path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')
    return { read, has: (name: string) => entries.has(name), target(id: string) {
      const target = relationships.get(relFile)?.get(id)
      requireDoc(target && entries.has(target))
      return target
    } }
  } catch (e) {
    if (e instanceof DocumentError) throw e
    throw new DocumentError('Invalid or corrupt Office document.')
  }
}
