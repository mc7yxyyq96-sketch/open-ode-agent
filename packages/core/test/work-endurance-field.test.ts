import { describe, expect, it } from 'vitest'
import { festivalFixtures, runEndurance, verifyFestivalPages, verifyFestivalSummary, verifyFestivalWorkbook } from '../scripts/work-endurance'
import { reportXlsx } from '../src/tools/work-office-report'

describe('optional long-work integration check', () => {
  it('skips without complete credentials and rejects nonlocal HTTP without echoing secrets', async () => {
    expect(await runEndurance({ ODE_WORK_MODEL: 'model' })).toEqual({ status: 'skipped' })
    expect(await runEndurance({ ODE_WORK_MODEL: 'm', ODE_WORK_API_KEY: 'test', ODE_WORK_BASE_URL: 'http://example.com' }))
      .toEqual({ status: 'failed', stage: 'configuration', calls: 0, approvals: [] })
  })

  it('has one shortage and the correct alternative price, parcel and budget in every generated scenario', () => {
    for (let i = 0; i < 30; i++) {
      const fixture = festivalFixtures()
      const { files, sources, venue } = fixture
      const sum = (name: string, state: string, place: string) => files[name]!.split('\n')
        .map(line => line.split(',')).reduce((n, [v, q, s]) => n + (s === state && v === place ? Number(q) : 0), 0)
      for (const place of ['东港', '南湖', '西桥']) {
        const gap = sum('报名.csv', '已确认', place) - sum('现场.csv', '可用', place) - sum('在途.csv', '准时', place)
        expect(Math.max(gap, 0)).toBe(place === venue ? fixture.shortage : 0)
      }
      const packs = Math.ceil(fixture.shortage / 10)
      const price = Number(/每批 (\d+) 元/.exec(files[venue + '印价.md']!)![1])
      const shipping = packs < 5 ? '轻件.md' : '整箱.md'
      const cost = price * packs + Number(/共 (\d+) 元/.exec(files[shipping]!)![1])
      const budget = cost < 230 ? '零星预算.md' : '专项预算.md'
      expect(sources.slice(-3)).toEqual([venue + '印价.md', shipping, budget])
      expect(cost).toBe(fixture.cost)
      expect(Number(/共 (\d+) 元/.exec(files[budget]!)![1]) - cost).toBe(fixture.balance)
    }
  })

  it('rejects wrong decision, missing native charts, mixed-up values, or numbers scattered in a PDF', () => {
    const d = festivalFixtures()
    const text = d.venue + '缺' + d.shortage + '册，印' + d.print + '册，合计' + d.cost + '元，'
    const yes = d.balance > 0 ? '余' : '超支'
    const no = d.balance > 0 ? '超支' : '余'
    verifyFestivalSummary(text + yes + Math.abs(d.balance) + '元', d)
    expect(() => verifyFestivalSummary(text + no + Math.abs(d.balance) + '元', d)).toThrow()
    const report = {
      title: '读书节', summary: '增印', sections: [], sources: [], chart: true,
      tables: d.groups.map((g, i) => ({ path: 'sheet' + i, summary: 'aggregate', columns: ['场馆', '合计'], values: g.map(row => [...row]) })),
    }
    expect(verifyFestivalWorkbook(reportXlsx(report), d)).toBe(3)
    expect(() => verifyFestivalWorkbook(reportXlsx({ ...report, chart: false }), d)).toThrow()
    report.tables[0]!.values[0]![1] = 9999
    expect(() => verifyFestivalWorkbook(reportXlsx(report), d)).toThrow()
    const pdf = ['摘要', ...d.groups.map(g => g.map(([v, n]) => v + '   ' + n).join('\n'))]
      .map((s, i) => '[PDF · 第 ' + (i + 1) + ' 页]\n' + s).join('\n')
    expect(verifyFestivalPages(pdf, d)).toBe(4)
    expect(() => verifyFestivalPages(pdf.replace('东港', '西桥'), d)).toThrow()
    expect(() => verifyFestivalPages(pdf.replaceAll('   ', '\n'), d)).toThrow()
  })
})
