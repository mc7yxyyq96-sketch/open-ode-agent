/** SA-03 / SA-04: Usage → Long tasks (GET / PUT /api/long-tasks) */
export interface LongTasksView {
  /** normal chats: a command still running after this many ms moves to the background (0 = off: killed at its timeout) */
  chatMs: number
  /** bots and their channel sessions (0 = off) */
  botMs: number
  /** an idle chat continues on its own when such a command ends */
  wake: boolean
  /** a bot message cut off by a restart of Ode Agent continues on its own */
  resumeAfterRestart: boolean
  chatChoices: number[]
  botChoices: number[]
}

export type LongTasksBody = Partial<Pick<LongTasksView, 'chatMs' | 'botMs' | 'wake' | 'resumeAfterRestart'>>
