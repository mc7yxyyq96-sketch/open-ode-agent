import type { SplitTaskState, WorkInsight } from '../agents/split'
import type { OfficePayload } from '../tools/work-office'
import { amountChange, localMeasure, type TableReceipt } from '../tools/work-table'
import { baselineSample, type BaselineSample } from './work-baselines'

type Source = { task: SplitTaskState; table: TableReceipt }

export function measurements(tasks: SplitTaskState[], receipts: Map<string, TableReceipt[]>) {
  const entries: Source[] = []
  for (const task of tasks) {
    if (task.superseded || task.status !== 'done' || task.workKind !== 'table' || task.insight) continue
    for (const table of receipts.get(task.id) ?? []) {
      if (localMeasure(table)) entries.push({ task, table })
    }
  }
  return entries
}

function sampleOf(table: TableReceipt) {
  const m = localMeasure(table)
  if (!m?.complete || table.values.length > 20 || JSON.stringify(table.values).length > 3200) return
  const { path, digest, sheet, values } = table
  return baselineSample.safeParse({ path, digest, sheet, values, operation: m.operation, value: m.value, groupBy: m.groupBy }).data
}

export function candidates(entries: Source[]) {
  const unique = new Map<string, BaselineSample>()
  for (const { table } of entries) {
    const sample = sampleOf(table)
    if (sample) unique.set(JSON.stringify([sample.path, sample.sheet, sample.groupBy, sample.operation, sample.value]), sample)
  }
  if (unique.size) return [...unique.values()]
}

export const differs = (i: WorkInsight) => i.rows.some(row => row.delta !== 0)

// Keep work assignments and their numbers stable until the planner finishes.
// An invalid or incomplete calculation can be superseded by a full follow-up.
export function comparisons(pins: BaselineSample[], entries: Source[]) {
  const matched: (Source & { insight: WorkInsight })[] = []
  const incomplete: string[] = []
  for (const pin of pins) {
    const same = entries.filter(({ table }) => {
      const m = localMeasure(table)!
      return table.path === pin.path && table.sheet === pin.sheet && m.operation === pin.operation &&
        m.value === pin.value && m.groupBy === pin.groupBy
    })
    if (!same.length) continue
    const full = same.find(({ table }) => localMeasure(table)?.complete && (!table.values.length || sampleOf(table)))
    if (!full) { incomplete.push(pin.path); continue }
    const { table } = full
    const old = new Map(pin.values)
    const latest = new Map(sampleOf(table)?.values ?? [])
    const rows = [...new Set([...latest.keys(), ...old.keys()])].map(key => {
      const before = old.get(key) ?? null
      const after = latest.get(key) ?? null
      return { key, before, after, delta: before === null || after === null ? null : amountChange(after, before) }
    })
    const insight: WorkInsight = {
      path: pin.path, sheet: pin.sheet, groupBy: pin.groupBy, metric: table.columns[1]!,
      beforeDigest: pin.digest, digest: table.digest, rows, verified: false,
    }
    // Equal measures already agree across the two independent runs.
    insight.verified = !differs(insight)
    matched.push({ ...full, insight })
  }
  return { matched, incomplete }
}

export function describe(i: WorkInsight, zh: boolean) {
  const added = i.rows.filter(row => row.before === null).length
  const absent = i.rows.filter(row => row.after === null).length
  const changed = i.rows.filter(row => row.delta !== null && row.delta !== 0).length
  const equal = i.rows.length - added - absent - changed
  return zh ? '变动 ' + changed + ' 组，新增 ' + added + ' 组，本次未出现 ' + absent + ' 组，持平 ' + equal + ' 组。'
    : changed + ' changed, ' + added + ' new, ' + absent + ' absent, ' + equal + ' unchanged.'
}

export function comparisonTable(i: WorkInsight, zh: boolean): OfficePayload['tables'][number] {
  return {
    comparison: true, measure: i.metric, path: i.path,
    columns: [i.groupBy, ...(zh ? ['基线', '本次', '变化'] : ['Baseline', 'Current', 'Change'])],
    values: i.rows.map(r => [r.key, r.before, r.after, r.delta]),
    summary: [i.sheet, i.metric, describe(i, zh), zh ? '空白代表该组缺席或无法计算差额。' : 'Blank means absent or no comparable change.',
      (zh ? '基线 ' : 'Baseline ') + i.beforeDigest.slice(0, 12) + ' → ' + i.digest.slice(0, 12)].filter(Boolean).join(' · '),
  }
}
