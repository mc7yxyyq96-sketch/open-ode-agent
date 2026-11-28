/**
 * INV-7c: when an approval may be answered "Always allow" — the one rule the desktop card, the phone's 待批准 page and
 * the server's phone check share (pure: no Node imports, so the renderer can use it via `@ode/core/always-offer`).
 *
 * Core already decides the hard part: it only puts `suggestedRule` on a request when saving that rule would really
 * let the same call through (`PermissionEngine.reusableRule`; never for dangerous commands, BL-280 for a few commands
 * outside the sandbox). On top of that the cards never offer "always" for: sensitive website actions (BL-098), core's
 * safety checks (BL-222), outbound drafts (BL-355b: you read each one), and running outside the sandbox without a
 * rule (BL-091b).
 */
export interface AlwaysOfferInput {
  suggestedRule?: string
  outsideSandbox?: unknown
  sensitive?: unknown
  safety?: boolean
  reason?: string
  draft?: unknown
}

/** `rule`: a plain card's "Always allow" (kept for this chat); `outside`: BL-280 "Always allow this kind" outside the sandbox */
export interface AlwaysOffer {
  kind: 'rule' | 'outside'
  rule: string
}

/** BL-222: reasons from core's built-in safety checks (asked every time; rules and auto mode can't skip them) */
export function isSafetyReason(reason: string | undefined): boolean {
  if (!reason) return false
  return (
    /^(?:dangerous command: |writes outside the workspace \(|accesses a possible secret file \(|reads a possible secret file \(|runs outside the sandbox: |sensitive browser action \()/.test(reason) ||
    ['command could not be parsed safely', 'runs a text as code (Invoke-Expression), which can’t be checked', 'runs a hidden (encoded) PowerShell command'].includes(reason)
  )
}

/** an outbound draft the card shows (BL-355b): then the card is the draft's Send / Cancel, never "always" */
export function draftShown(d: unknown): boolean {
  const x = d as { body?: unknown; tool?: unknown; why?: unknown } | null | undefined
  return !!x && typeof x.body === 'string' && typeof x.tool === 'string' && typeof x.why === 'string'
}

export function alwaysOffer(p: AlwaysOfferInput | null | undefined): AlwaysOffer | undefined {
  const rule = typeof p?.suggestedRule === 'string' && p.suggestedRule ? p.suggestedRule : undefined
  if (!p || !rule || p.sensitive) return undefined
  if (p.outsideSandbox !== undefined) return { kind: 'outside', rule }
  if (draftShown(p.draft) || p.safety || isSafetyReason(p.reason)) return undefined
  return { kind: 'rule', rule }
}

/**
 * `Bash(npm test*)` → { tool: 'Bash', spec: 'npm test' }; `Edit(src/**)` → { tool: 'Edit', spec: 'src/**' };
 * `WebFetch` → { tool: 'WebFetch' } — so a card can say in words what the rule lets through
 */
export function alwaysRuleParts(rule: string): { tool: string; spec?: string } {
  const m = /^([^()]+)\((.*)\)$/.exec(rule.trim())
  if (!m) return { tool: rule.trim() }
  const tool = m[1]!.trim()
  let spec = m[2]!.trim()
  if (tool === 'Bash' || tool === 'BashOutsideSandbox' || tool === 'PowerShell') spec = spec.replace(/:?\*$/, '').trim()
  return spec ? { tool, spec } : { tool }
}
