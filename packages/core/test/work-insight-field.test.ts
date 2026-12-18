import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { runInsight, ticketFixtures, verifyTicketChanges } from '../scripts/work-insight'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
function sum(csv: string) {
  const totals: Record<string, number> = {}
  for (const line of csv.trimEnd().split('\n').slice(1)) {
    const [stage, , tickets] = line.split(',')
    totals[stage!] = (totals[stage!] ?? 0) + Number(tickets)
  }
  return totals
}

describe('optional cross-session work integration check', () => {
  it('skips incomplete setup and declines nonlocal HTTP without leaking secrets', async () => {
    expect(await runInsight({ ODE_WORK_MODEL: 'm' })).toEqual({ status: 'skipped' })
    const output = await runInsight({ ODE_WORK_MODEL: 'm', ODE_WORK_API_KEY: 'secret', ODE_WORK_BASE_URL: 'http://example.org' })
    expect(output).toEqual({ status: 'failed', stage: 'configuration', calls: 0, approvals: [] })
  })

  it('always tests one increase, decrease, unchanged group, addition and absence', () => {
    for (let i = 0; i < 30; i++) {
      const f = ticketFixtures()
      expect(sum(f.prior)).toEqual(f.old)
      expect(sum(f.current)).toEqual(f.now)
      const [up, down, same, removed, added] = f.rows
      expect(up!.delta).toBeGreaterThan(0)
      expect(down!.delta).toBeLessThan(0)
      expect(same!.delta).toBe(0)
      expect(removed).toMatchObject({ after: null, delta: null })
      expect(added).toMatchObject({ before: null, delta: null })
    }
  })

  it('allows different sort order but rejects stale digests, omitted rows and zero substitution', () => {
    const f = ticketFixtures()
    const check = {
      path: 'tickets.csv', groupBy: 'Stage', verified: true, rows: [...f.rows].reverse(),
      digest: digest(f.current), beforeDigest: digest(f.prior),
    }
    verifyTicketChanges(f, check)
    for (const patch of [
      { digest: check.beforeDigest }, { verified: false }, { rows: check.rows.slice(1) },
      { rows: check.rows.map(r => ({ ...r, after: r.after ?? 0 })) },
      { rows: check.rows.map(r => ({ ...r, delta: r.delta === null ? null : -r.delta })) },
    ]) expect(() => verifyTicketChanges(f, { ...check, ...patch })).toThrow()
  })
})
