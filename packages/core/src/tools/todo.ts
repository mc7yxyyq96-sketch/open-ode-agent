import { z } from 'zod'
import { defineTool } from './types'

export const todoItem = z.object({
  content: z.string().describe('Imperative task, e.g. "Fix discount math"'),
  status: z.enum(['pending', 'in_progress', 'completed']),
})
export type TodoItem = z.infer<typeof todoItem>

/** Maintain the task list shown in the UI. The whole list is replaced on every call. */
export const todoWriteTool = defineTool({
  name: 'TodoWrite',
  kind: 'read',
  description:
    'Create or update the task list for multi-step work (3+ steps). Send the full list every time; keep exactly one item in_progress while working and mark items completed as soon as they are done. Skip it for trivial one-step tasks.',
  inputSchema: z.object({ todos: z.array(todoItem) }),
  subject: () => ({ tool: 'TodoWrite', kind: 'read', paths: [] }),
  async execute(i, ctx) {
    ctx.todos = i.todos
    const done = i.todos.filter((t) => t.status === 'completed').length
    return { output: `Todo list updated (${done}/${i.todos.length} completed).` }
  },
})
