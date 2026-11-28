/** BL-270c / BL-270e: Auto-review for ordinary (non-bot) chats — GET / PUT /api/auto-review */

export interface AutoReviewCounts {
  allowed: number
  asked: number
}

export interface AutoReviewResponse {
  /** off when unset */
  autoReview: boolean
  /** BL-270e: `provider/model` when a separate reviewer is set; omitted = this chat's or the bot's own model */
  autoReviewModel?: string
  /** steps let through / still handed to you since Ode Agent started (omitted before any) */
  reviewed?: AutoReviewCounts
  settingsFile: string
}

export interface AutoReviewBody {
  autoReview?: boolean
  /** `provider/model`, or null / '' to use the chat's or bot's own model again */
  autoReviewModel?: string | null
}
