
import type { LibrarySkillSummary } from '@ode/server'

const row = (name: string, layer: LibrarySkillSummary['layer'], enabled = true, extra: Partial<LibrarySkillSummary> = {}): LibrarySkillSummary => ({
  name,
  description: `${name} helper`,
  path: '',
  layer,
  enabled,
  removable: false,
  editable: false,
  ...extra,
})
const _list = [
  row('write-tests', 'builtin', true, { for: 'coding', description: 'Add tests for a change' }),
  row('code-review', 'builtin', false, { for: 'coding' }),
  row('trip-plan', 'builtin', true, { for: 'assistant' }),
  row('weekly-bills', 'user'),
]

