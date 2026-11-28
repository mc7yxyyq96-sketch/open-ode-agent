// SA-16: risk switches (desktop and CLI share these). Kept off client.ts, which is at its size cap.
import type { RiskSwitchesResponse, SecretHintsResponse, WaitingResponse } from '@ode/server'
import { SkillsClientMethods } from './client-skills'

export type RiskClientVia = 'desktop' | 'cli'

export abstract class RiskClientMethods extends SkillsClientMethods {
  /** every risk switch, its warning (en + zh), the text version and the consent */
  riskSwitches() {
    return this.req<RiskSwitchesResponse>('GET', '/api/risk-switches')
  }
  /** turn on after the user read the warning (`textVersion`) and typed the switch name (`ack`) */
  enableRiskSwitch(id: string, b: { via: RiskClientVia; textVersion: string; ack: string }) {
    return this.req<RiskSwitchesResponse>('POST', `/api/risk-switches/${encodeURIComponent(id)}/enable`, b)
  }
  /** turning off needs no confirm */
  disableRiskSwitch(id: string, via: RiskClientVia) {
    return this.req<RiskSwitchesResponse>('POST', `/api/risk-switches/${encodeURIComponent(id)}/disable`, { via })
  }
  /** INV-7i: salted hashes + lengths of the keys only the vault / environment knows (never the values) — the renderer masks them on screen */
  secretHints() {
    return this.req<SecretHintsResponse>('GET', '/api/secret-hints')
  }
  /** INV-7g: everything waiting on you (approvals + questions, masked) (the bell's 待处理 group); `known` = ids still shown, so `closed` says what became of them */
  waiting(known: string[] = []) {
    return this.req<WaitingResponse>('GET', `/api/waiting${known.length ? `?known=${encodeURIComponent(known.slice(0, 50).join(','))}` : ''}`)
  }
}
