import { crc32, deflateRawSync } from 'node:zlib'

/** ZIP32 for small OOXML packages. Part names come only from trusted writers. */
export function officeZip(parts: Record<string, string>) {
  const entries: Buffer[] = []
  const index: Buffer[] = []
  let offset = 0
  for (const [name, body] of Object.entries(parts)) {
    const filename = Buffer.from(name, 'ascii')
    const data = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body)
    const compressed = deflateRawSync(data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt16LE(0x21, 12) // deterministic DOS date 1980-01-01
    header.writeUInt32LE(crc32(data), 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(filename.length, 26)
    entries.push(header, filename, compressed)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    header.copy(central, 6, 4)
    central.writeUInt32LE(offset, 42)
    index.push(central, filename)
    offset += header.length + filename.length + compressed.length
  }
  const directory = Buffer.concat(index)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(index.length / 2, 8)
  end.writeUInt16LE(index.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...entries, directory, end])
}

export const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const xml = (text: string) => text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
export const lines = (s: string) => s.replace(/\r\n?/g, '\n').split('\n')
export const units = (s: string) => Array.from(s).reduce((n, c) => n + (c.codePointAt(0)! > 255 ? 2 : 1), 0)

export function relationships(refs: [string, string][]) {
  const rels = refs.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${officeRel}/${type}" Target="${target}"/>`)
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels.join('') + '</Relationships>'
}

// Attachments are reached through their parent part's relationships, never
// directly from the workbook. The default .rels content type covers links.
export type OfficeAttachment = { file: string; type?: 'drawing' | 'drawingml.chart'; body: string }
export function officePackage(directory: 'word' | 'xl', main: string, parts: [string, string, string][], attachments: OfficeAttachment[] = []) {
  const word = directory === 'word'
  const root = word ? 'document.xml' : 'workbook.xml'
  const mime = 'application/vnd.openxmlformats-officedocument.' + (word ? 'wordprocessingml.' : 'spreadsheetml.')
  const overrides = [[word ? 'document.main' : 'sheet.main', root], ...parts].map(([kind, file]) =>
    `<Override PartName="/${directory}/${file}" ContentType="${mime}${kind}+xml"/>`)
  for (const { file, type } of attachments) if (type)
    overrides.push('<Override PartName="/' + directory + '/' + file + '" ContentType="application/vnd.openxmlformats-officedocument.' + type + '+xml"/>')
  return officeZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' + overrides.join('') + '</Types>',
    '_rels/.rels': relationships([['officeDocument', directory + '/' + root]]),
    [directory + '/' + root]: main,
    [directory + '/_rels/' + root + '.rels']: relationships(parts.map(([kind, file]) => [kind, file])),
    ...Object.fromEntries(parts.map(([, file, content]) => [directory + '/' + file, content])),
    ...Object.fromEntries(attachments.map(({ file, body }) => [directory + '/' + file, body])),
  })
}
