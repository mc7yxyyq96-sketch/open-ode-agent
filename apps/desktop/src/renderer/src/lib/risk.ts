// SA-17: desktop side of the risk switches. One small store (the list from the computer, the dialog that is open, the
// panel) so App.tsx only renders <RiskSwitchesHost> and calls ensureRiskSwitch() before picking Full access.
import type { AgentClient } from '@ode/client'
import type { RiskSwitchEntry, RiskSwitchesResponse } from '@ode/server'
import { getLocale } from '../i18n'

export type RiskSwitch = RiskSwitchEntry
type RiskClient = Pick<AgentClient, 'riskSwitches' | 'enableRiskSwitch' | 'disableRiskSwitch'>

export interface RiskUiState {
  list?: RiskSwitchesResponse
  /** the switch whose warning is open, and who waits for the answer */
  asking?: { id: string; resolve: (ok: boolean) => void }
  panel: boolean
  error?: string
}

let state: RiskUiState = { panel: false }
const subs = new Set<() => void>()
const set = (patch: Partial<RiskUiState>) => {
  state = { ...state, ...patch }
  for (const f of subs) f()
}
export const riskUi = {
  get: () => state,
  subscribe(f: () => void) {
    subs.add(f)
    return () => void subs.delete(f)
  },
  /** tests */
  reset(s: Partial<RiskUiState> = {}) {
    state = { panel: false, ...s }
    for (const f of subs) f()
  },
}

/** the warning in the UI language */
export const riskText = (sw: RiskSwitch) => (getLocale() === 'zh-CN' ? sw.text.zh : sw.text.en)

/** P10: what this switch means together with your other settings, in the UI language */

/** high-level switches need the box ticked and the switch name typed; medium ones the box */
export function riskAckOk(sw: Pick<RiskSwitch, 'id' | 'level'>, checked: boolean, typed: string): boolean {
  return checked && (sw.level !== 'high' || typed.trim() === sw.id)
}

/** switches in force (the red indicator), and Full access held back until it's confirmed once more */
export function riskIndicator(list: RiskSwitchesResponse | undefined): { on: RiskSwitch[]; reconfirm: RiskSwitch[] } {
  const all = list?.switches ?? []
  return { on: all.filter((s) => s.on), reconfirm: all.filter((s) => !s.on && s.needsReconfirm) }
}

export async function refreshRisk(client: RiskClient | undefined) {
  if (!client) return
  try {
    set({ list: await client.riskSwitches() })
  } catch {}
}

export const openRiskPanel = () => set({ panel: true })
export const closeRiskPanel = () => set({ panel: false, error: undefined })

/** show the warning for a switch; resolves true once the user confirmed and the computer turned it on */
export function askRiskConsent(id: string): Promise<boolean> {
  state.asking?.resolve(false)
  return new Promise((resolve) => set({ asking: { id, resolve }, error: undefined }))
}

/** before something that needs a switch: true right away when it is on, else after the warning was confirmed */
export async function ensureRiskSwitch(client: RiskClient, id: string): Promise<boolean> {
  await refreshRisk(client)
  if (state.list?.switches.find((s) => s.id === id)?.on) return true
  return askRiskConsent(id)
}

/** the dialog's confirm button */
export async function confirmRisk(client: RiskClient, sw: RiskSwitch, ack: string) {
  try {
    const list = await client.enableRiskSwitch(sw.id, { via: 'desktop', textVersion: sw.textVersion, ack })
    const asking = state.asking
    set({ list, asking: undefined, error: undefined })
    asking?.resolve(true)
  } catch (e: any) {
    // the warning changed meanwhile: show the new text, the user reads and confirms again
    await refreshRisk(client)
    set({ error: e?.message ?? String(e) })
  }
}

export function cancelRisk() {
  const asking = state.asking
  set({ asking: undefined, error: undefined })
  asking?.resolve(false)
}

export async function turnRiskOff(client: RiskClient, id: string) {
  try {
    set({ list: await client.disableRiskSwitch(id, 'desktop'), error: undefined })
  } catch (e: any) {
    set({ error: e?.message ?? String(e) })
  }
}
