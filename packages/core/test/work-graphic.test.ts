import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodePng, encodePng } from '../src/context/image-resize'
import type { ToolContext } from '../src/tools/types'
import { createWorkGraphic, type GraphicReceipt } from '../src/tools/work-graphic'
import { graphicChart } from '../src/tools/work-graphic-chart'
import type { OfficePayload } from '../src/tools/work-office'

const host = process.env.OPENODE_INKSCAPE_PATH ?? '/usr/bin/inkscape'
const input = { name: '返工量' }
const file = input.name + '.png'
const data = (): OfficePayload => ({
  title: '钣金车间返工量', summary: '门板增加 3 件。', sections: [], sources: [],
  tables: [{
    path: '台账.csv', comparison: true, measure: 'sum(件数)', summary: '变化', columns: ['部件', '基线', '本次', '变化'],
    values: [['门板', 21, 24, 3], ['配件', 20, 18, -2], ['机架', null, 14, null], ['把手', 0, null, null], ['侧板', 5, 5, 0]],
  }],
})

describe('Reviewed PNG chart', () => {
  it('graphs increases, decreases, absent groups and unchanged totals without conflating zero and missing', () => {
    const { svg, preview } = graphicChart(data(), true)
    for (const s of ['件数合计', '门板', '基线', '本次', '变化', '+3', '-2', '新增', '本次缺失', '0']) expect(svg).toContain('>' + s + '<')
    expect(svg.match(/>—</g)).toHaveLength(2)
    expect(preview.join('\n')).toContain('把手    0    —    —')
    const report = data()
    const table = report.tables[0]!
    table.values = Array.from({ length: 40 }, (_, i) => ['G' + i, i < 20 ? i : null, i < 20 ? null : i, null])
    expect(graphicChart(report, false).svg).toContain('>G39<')
    table.values.push(['G40', 7, 8, 1])
    expect(() => graphicChart(report, false)).toThrow()
  })

  it('only inserts escaped text and preserves exact decimals, including changes smaller than a pixel', () => {
    const report = data()
    report.title = '</text><image href="file:///tmp/test"/>'
    const table = report.tables[0]!
    table.path = '"><script>alert(1)</script>'
    table.values = [['</text><g onload="do()">&', '99999999999999999', '100000000000000000', '1'], ['Tiny', -0.3, 0, 0.3]]
    const { svg } = graphicChart(report, false)
    expect(svg).not.toMatch(/<image|<script|<g onload| href="/)
    expect(svg).toContain('&lt;/text&gt;')
    for (const s of ['99999999999999999', '100000000000000000', '+1', '+0.3']) expect(svg).toContain('>' + s + '<')
    table.values[0]![0] = 'opaque\u202Ehidden'
    expect(() => graphicChart(report, false)).toThrow()
  })

  it('requires a trusted comparison marker and never falls back from invalid measurements to an unrelated chart', () => {
    const report = data()
    const table = report.tables[0]!
    delete table.comparison
    expect(() => graphicChart(report, false)).toThrow()
    report.tables.push({ path: 'cost.csv', summary: 'Totals', columns: ['Team', 'Amount'], values: [['North', 0], ['South', -7]] })
    const { svg } = graphicChart(report, false)
    expect(svg).toContain('Grouped summary')
    expect(svg).toContain('>South<')
    expect(svg).not.toContain('>门板<')
    table.comparison = true
    table.values[0]![2] = '9"/><image/>'
    expect(() => graphicChart(report, false)).toThrow()
    table.values[0] = ['A', null, 7, 7]
    expect(() => graphicChart(report, false)).toThrow()
    report.tables.shift()
    report.tables[0]!.summary = 'Truncated 2/3'
    expect(() => graphicChart(report, false)).toThrow()
  })
})

describe('Desktop OfficeGraphic', () => {
  let root: string, target: string
  let ctx: ToolContext
  const receipts: GraphicReceipt[] = []
  const collect = (r: GraphicReceipt) => receipts.push(r)
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-ink-test-')))
    ctx = { cwd: path.join(root, 'workspace'), readFiles: new Set() }
    await fs.mkdir(ctx.cwd)
    target = path.join(ctx.cwd, file)
    vi.stubEnv('OPENODE_INKSCAPE_PATH', path.join(root, 'missing'))
    receipts.length = 0
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('binds exactly one local path and freezes reviewed rows at construction time', async () => {
    const payload = data()
    const tool = createWorkGraphic(payload, collect)
    payload.tables[0]!.values[0]![0] = 'other'
    expect(tool.subject(input, ctx)).toEqual({ kind: 'edit', tool: 'OfficeGraphic', paths: [target] })
    const preview = await tool.preview!(input, ctx)
    for (const text of [file, 'Inkscape', '门板    21    24    3', '台账.csv']) expect(preview).toContain(text)
    expect(preview).not.toContain('other')
    for (const name of ['../dir', file, 'CON', '/tmp/other', '--help', 'bad\\path']) {
      expect((await tool.execute({ name }, ctx)).isError).toBe(true)
    }
    expect(tool.inputSchema.safeParse({ ...input, svg: '<svg/>' }).success).toBe(false)
    expect(await fs.readdir(ctx.cwd)).toEqual([])
  })

  it('fails before rendering on stale inputs, missing permissions, an existing destination or interruption', async () => {
    const tool = createWorkGraphic(data(), collect)
    const run = async () => (await tool.execute(input, ctx)).output
    expect(await run()).toContain('未找到 Inkscape')
    expect((await createWorkGraphic(data(), collect, async () => false).execute(input, ctx)).output).toContain('已变更')
    ctx.readDenied = (p, op) => p === target && op === 'Read'
    expect(await run()).toContain('禁止')
    ctx.readDenied = undefined
    ctx.editDenied = p => p === target ? 'denied' : undefined
    expect(await run()).toContain('禁止')
    ctx.editDenied = undefined
    await fs.writeFile(target, 'original')
    expect(await run()).toContain('已存在')
    ctx.signal = AbortSignal.abort()
    expect(await run()).toContain('已取消')
    expect(await fs.readFile(target, 'utf8')).toBe('original')
    expect(receipts).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('refuses project-local executables including aliased paths', async () => {
    const binary = path.join(ctx.cwd, 'inkscape')
    const link = path.join(root, 'outside')
    await fs.writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    await fs.symlink(binary, link)
    for (const file of [binary, link, './inkscape']) {
      vi.stubEnv('OPENODE_INKSCAPE_PATH', file)
      expect((await createWorkGraphic(data(), collect).execute(input, ctx)).output).toContain('未找到 Inkscape')
    }
    expect(receipts).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('isolates the profile, validates the PNG structure, and retires a stale publication', async () => {
    const exe = path.join(root, 'inkscape')
    const filename = path.join(root, 'rendered.png')
    await fs.writeFile(exe, [
      '#!/bin/sh', 'set -eu', 'test "$HOME" = "$PWD"', 'test "$INKSCAPE_PROFILE_DIR" = "$PWD/profile"',
      'test -z "${SAMPLE_HOST_CREDENTIAL-}"', 'test -f chart.svg', 'test "$4" = chart.svg',
      'cp "$(dirname "$0")/rendered.png" chart.png', '',
    ].join('\n'), { mode: 0o700 })
    vi.stubEnv('OPENODE_INKSCAPE_PATH', exe)
    vi.stubEnv('SAMPLE_HOST_CREDENTIAL', 'not-for-child')
    const { width, height } = graphicChart(data(), true)
    const make = (w: number) => encodePng({ width: w, height, channels: 3, pixels: new Uint8Array(w * height * 3) })
    const valid = make(width)
    const corrupt = Buffer.from(valid)
    corrupt[29] ^= 1
    for (const bytes of [make(12), corrupt, valid.subarray(0, -12), Buffer.concat([valid, Buffer.from('extra')])]) {
      await fs.writeFile(filename, bytes)
      expect((await createWorkGraphic(data(), collect).execute(input, ctx)).output).toContain('有效的 PNG')
    }
    await fs.writeFile(filename, valid)
    const current = async () => !existsSync(target)
    expect((await createWorkGraphic(data(), collect, current).execute(input, ctx)).output).toContain('已变更')
    expect(await fs.readdir(ctx.cwd)).toEqual([])
    expect(receipts).toEqual([])
  }, 15_000)

  it.skipIf(!existsSync(host))('renders with local Inkscape and reads back exact PNG dimensions, colours, bytes and digest', async () => {
    vi.stubEnv('OPENODE_INKSCAPE_PATH', host)
    const tool = createWorkGraphic(data(), collect)
    const result = await tool.execute(input, ctx)
    expect(result.isError, result.output).toBeFalsy()
    expect(await fs.readdir(ctx.cwd)).toEqual([file])
    const bytes = await fs.readFile(target)
    const { width, height, channels, pixels } = decodePng(bytes)!
    expect({ width, height }).toMatchObject({ width: 1536, height: 887 })
    const rgb = (x: number, y: number) => {
      const at = (y * width + x) * channels
      return [...pixels.subarray(at, at + 3)]
    }
    expect(rgb(430, 288)).toEqual([144, 163, 173])
    expect(rgb(430, 310)).toEqual([0, 123, 106])
    expect(rgb(430, 504)).toEqual([255, 255, 255])
    expect(rgb(430, 526)).toEqual([0, 123, 106])
    expect(receipts).toEqual([{ format: 'png', path: file, bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') }])
    expect(JSON.parse(result.output).files).toEqual(receipts)
    expect(ctx.readFiles.has(target)).toBe(true)
    expect((await tool.execute(input, ctx)).output).toContain('已存在')
  }, 40_000)
})
