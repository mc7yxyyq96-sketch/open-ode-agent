// SA-03 / SA-04: Usage → Long tasks. Kept off client.ts, which is at its size cap.
import type { LongTasksBody, LongTasksView } from '@ode/server'
import { RiskClientMethods } from './client-risk'

export abstract class LongTaskClientMethods extends RiskClientMethods {
  /** chats / bots hand long commands to the background after this long; wake; bot resume after a restart */
  longTasks() {
    return this.req<LongTasksView>('GET', '/api/long-tasks')
  }
  setLongTasks(patch: LongTasksBody) {
    return this.req<LongTasksView>('PUT', '/api/long-tasks', patch)
  }
}
