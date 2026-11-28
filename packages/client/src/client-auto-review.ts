// BL-270c: Auto-review for ordinary chats (kept off client.ts, size cap).
import type { AutoReviewResponse } from '@ode/server'
import { ArchiveClientMethods } from './client-archive'

export abstract class AutoReviewClientMethods extends ArchiveClientMethods {
  /** the switch for ordinary chats (off by default) and how many steps it let through / handed to you since start */
  autoReview() {
    return this.req<AutoReviewResponse>('GET', '/api/auto-review')
  }
  /** turn it on or off; applies from the next step, also in an already-open chat. Bots keep their own switch. */
  setAutoReview(autoReview: boolean) {
    return this.req<AutoReviewResponse>('PUT', '/api/auto-review', { autoReview })
  }
  /** BL-270e: pick the reviewer (`provider/model`), or null to use this chat's or the bot's own model again. */
  setAutoReviewModel(autoReviewModel: string | null) {
    return this.req<AutoReviewResponse>('PUT', '/api/auto-review', { autoReviewModel })
  }
}
