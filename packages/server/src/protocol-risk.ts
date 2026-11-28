// SA-16: risk switches over the API (desktop, CLI)
import type { SaRiskSwitchView, SaRiskVia } from '@ode/core'

export interface RiskSwitchEntry extends SaRiskSwitchView {
  /** chats set to this switch's mode that are held back while it is off (Full access: work like Auto) */
  waiting?: number
}

export interface RiskSwitchesResponse {
  switches: RiskSwitchEntry[]
  /** how many switches are on now (the persistent indicator) */
  on: number
}

/** turning on: the warning version the user read and the switch name they typed */
export interface RiskEnableBody {
  via: SaRiskVia
  textVersion: string
  ack: string
}

export interface RiskDisableBody {
  via: SaRiskVia
}

/** 409 body when Full access is picked for a chat and the switch is off */
export interface RiskConsentNeeded {
  error: string
  code: 'risk-consent-needed'
  switch: string
  textVersion: string
}
