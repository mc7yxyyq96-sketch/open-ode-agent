/**
 * SA-16: the risk-switch panel routes. GET lists every switch (text in both languages, the current text version, the
 * consent and how many chats it holds back); enable needs the text version the user read plus the switch name they
 * typed (409 when the warning changed); disable needs nothing. Tool calls can't reach these (the permission engine
 * refuses them, see core saRiskToolTouch).
 */
import type { Hono } from 'hono'
import { SA_FULL_ACCESS, SaRiskConsentError, SaRiskConsents, saRiskSwitch, saRiskTextVersion, type SaRiskVia, type SessionMeta } from '@ode/core'
import type { RiskConsentNeeded, RiskSwitchEntry, RiskSwitchesResponse } from './protocol-risk'

const stores = new Map<string, SaRiskConsents>()

/** one consent store per agent home (its reads are cached by file stamp, so asking it every decision is cheap) */
export function riskConsents(home: string): SaRiskConsents {
  let s = stores.get(home)
  if (!s) stores.set(home, (s = new SaRiskConsents(home)))
  return s
}

/** the permission engine's Full access check for chats in this home */
export const fullAccessGate = (home: string) => () => riskConsents(home).isOn(SA_FULL_ACCESS)

/** a chat may be switched to Full access only while the switch is on (or it already was set to it) */
export function riskConsentNeeded(home: string, mode: string | undefined, current: string | undefined): RiskConsentNeeded | undefined {
  if (mode !== 'fullAccess' || current === 'fullAccess' || riskConsents(home).isOn(SA_FULL_ACCESS)) return undefined
  return { error: 'Full access is off. Turn on the Full access risk switch first.', code: 'risk-consent-needed', switch: SA_FULL_ACCESS, textVersion: saRiskTextVersion(saRiskSwitch(SA_FULL_ACCESS)!) }
}

const VIAS: SaRiskVia[] = ['desktop', 'cli']
const viaOf = (v: unknown): SaRiskVia | undefined => (VIAS.includes(v as SaRiskVia) ? (v as SaRiskVia) : undefined)

export interface RiskRouteDeps {
  home: string
  /** stored chats (for "held back" counts) */
  metas: () => SessionMeta[]
  /** the default mode new chats get (settings.permissions.defaultMode) */
  defaultMode: () => string | undefined
}

export function riskSwitchesView(d: RiskRouteDeps): RiskSwitchesResponse {
  const c = riskConsents(d.home)
  const switches: RiskSwitchEntry[] = c.list().map((v) => {
    if (v.id !== SA_FULL_ACCESS) return v
    let waiting = 0
    try {
      waiting = d.metas().filter((m) => m.mode === 'fullAccess').length + (d.defaultMode() === 'fullAccess' ? 1 : 0)
    } catch {}
    // SA-20: Full access from before this framework (no consent on record) needs one confirm after the upgrade
    const legacy = !v.on && !c.record(v.id) && waiting > 0
    return { ...v, needsReconfirm: v.needsReconfirm || legacy, ...(v.on ? {} : { waiting }) }
  })
  return { switches, on: switches.filter((s) => s.on).length }
}

export function riskRoutes(app: Hono, d: RiskRouteDeps): void {
  const c = riskConsents(d.home)
  app.get('/api/risk-switches', (ctx) => ctx.json(riskSwitchesView(d)))
  app.post('/api/risk-switches/:id/enable', async (ctx) => {
    const b = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>
    const via = viaOf(b.via)
    if (!via) return ctx.json({ error: 'say which app is asking (desktop or cli)' }, 400)
    try {
      c.enable(ctx.req.param('id'), { via, textVersion: String(b.textVersion ?? ''), ack: String(b.ack ?? '') })
    } catch (e) {
      if (!(e instanceof SaRiskConsentError)) throw e
      const status = e.code === 'unknown-switch' ? 404 : e.code === 'stale-text' ? 409 : 400
      return ctx.json({ error: e.message, code: `risk-${e.code}` }, status)
    }
    return ctx.json(riskSwitchesView(d))
  })
  app.post('/api/risk-switches/:id/disable', async (ctx) => {
    const b = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>
    try {
      c.disable(ctx.req.param('id'), { via: viaOf(b.via) ?? 'desktop' })
    } catch (e) {
      if (!(e instanceof SaRiskConsentError)) throw e
      return ctx.json({ error: e.message, code: `risk-${e.code}` }, 404)
    }
    return ctx.json(riskSwitchesView(d))
  })
}
