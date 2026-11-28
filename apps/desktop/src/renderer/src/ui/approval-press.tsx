// BL-225: the BL-220 double-press guard for approvals that are not docked in a chat card — the Helpers panel rows
// and other approval surfaces. A fast second press used to land on the approval that had just taken the first one's
// place (`mkdir -p logs`, then `rm -rf build`) and approve it unread. Same rules as ApprovalBar:
//  - Allow is ignored for APPROVAL_ARM_MS after the approval appears or after any approval in this window was answered
//    (the window-wide approvalClock, so a press on the chat card also arms these rows and the other way round);
//  - Deny is never held back;
//  - an answered approval locks its buttons ("Allowing…/Denying…") until the server confirms; a failure unlocks it.
import { approvalArmLeft, approvalClock, approvalPressAllowed } from '@ode/client'
import { useEffect, useRef, useState } from 'react'
import { t as tr } from '../i18n'

export type PressDecision = 'approve' | 'deny'

/** `go` resolves false (or rejects) when the answer did not go through: the buttons unlock again */
export type PressGo = () => unknown | Promise<unknown>

export function useApprovalPress() {
  const shownAt = useRef(Date.now())
  const armMs = useRef(approvalArmLeft(Date.now(), shownAt.current, approvalClock.lastAnsweredAt()))
  const [arming, setArming] = useState(armMs.current > 0)
  const [heldBack, setHeldBack] = useState(false)
  const [sent, setSent] = useState<PressDecision | null>(null)
  const sentRef = useRef<PressDecision | null>(null)
  useEffect(() => {
    const left = approvalArmLeft(Date.now(), shownAt.current, approvalClock.lastAnsweredAt())
    if (left <= 0) return setArming(false)
    const id = setTimeout(() => setArming(false), left)
    return () => clearTimeout(id)
  }, [])
  useEffect(() => {
    if (!heldBack) return
    const id = setTimeout(() => setHeldBack(false), 2600)
    return () => clearTimeout(id)
  }, [heldBack])
  const unlock = () => {
    sentRef.current = null
    setSent(null)
  }
  const press = (d: PressDecision, go: PressGo) => {
    if (sentRef.current) return
    if (d !== 'deny' && !approvalPressAllowed(Date.now(), shownAt.current, approvalClock.lastAnsweredAt())) {
      setHeldBack(true)
      return
    }
    approvalClock.answered()
    sentRef.current = d
    setSent(d)
    setHeldBack(false)
    void Promise.resolve()
      .then(go)
      .then(
        (ok) => ok === false && unlock(),
        () => unlock(),
      )
  }
  return { arming: arming && !sent, armMs: armMs.current, heldBack: heldBack && !sent, sent, press }
}

export type ApprovalPress = ReturnType<typeof useApprovalPress>

/** label for a button: "Allowing…" / "Denying…" while its answer is on the way */
export function pressLabel(p: ApprovalPress, d: PressDecision, idle: string): string {
  return p.sent === d ? (d === 'deny' ? tr('Denying…') : tr('Allowing…')) : idle
}

/** the thin arm line (absolute, top edge of the row) and the "held back" note (full row width) */
export function PressGuardBits({ p }: { p: ApprovalPress }) {
  return (
    <>
      {p.arming && <span className="approval-arm press-arm" style={{ animationDuration: `${p.armMs}ms` }} aria-hidden />}
      {p.heldBack && (
        <div className="approval-held press-held xsmall" role="status" data-testid="approval-held">
          {tr('Held back a quick second press — read this one first')}
        </div>
      )}
    </>
  )
}

/** classes for the row: arming dims Allow, sent shows progress */
export function pressClass(p: ApprovalPress): string {
  return `${p.arming ? ' arming' : ''}${p.sent ? ' sent' : ''}`
}
