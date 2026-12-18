import { TASK_TOOL, type ChatItem, type ToolItem } from '@ode/client'
import { teamRoleOf } from './fold-team'
import { maskText } from './mask'

export type FoldSource = { path: string; action: 'read' | 'edit'; toolId: string; agentId?: string; readers?: string[] }
export const readersOf = (file: FoldSource) => file.readers ?? (file.agentId ? [file.agentId] : [])
type Receipt = { id: string; toolCallId?: string; role?: string; parentAgentId?: string; readPaths?: string[] }

// The renderer can't import permission/engine (Node). Omit the same secret-looking
// names up front. FilePeek still checks permissions, real paths and symlinks on open.
const sensitive = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519).*|\.(?:netrc|npmrc|pypirc|pgpass|git-credentials|ssh|aws|git)|\.?kubeconfig|(?:token|auth|service-account.*)\.json|.*(?:credentials|secret|api-?key).*)$/i
const drive = /^[a-z]:\//i

function relativeFile(raw: unknown, root: string, windows: boolean) {
  if (typeof raw !== 'string' || !raw || (!windows && raw.includes('\\'))) return
  let file = raw.replaceAll('\\', '/')
  if (file.startsWith('/') || drive.test(file)) {
    const prefix = file.slice(0, root.length)
    if (windows ? prefix.toLowerCase() !== root.toLowerCase() : prefix !== root) return
    file = file.slice(root.length)
  }
  if (file.startsWith('/') || file.endsWith('/') || /[:\p{Cc}\p{Bidi_Control}]/u.test(file)) return
  const parts = file.split('/').filter((s) => s && s !== '.')
  if (!parts.length || parts[0] === '~' || parts.some((s) => s === '..' || sensitive.test(s) || maskText(s) !== s)) return
  if (windows && parts.some((s) => /[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s))) return
  return parts.join('/')
}

// Reopened history initially labels even a missing tool-result "done".
function completed(call: ToolItem) {
  return call.status === 'done' && !call.isError && (call.output !== undefined || call.isError === false)
}

/** Latest successful file operations, without interpreting command lines, reports or file contents. */
export function foldSources(items: ChatItem[], cwd: string, stored: Receipt[] = []): FoldSource[] {
  const base = cwd.replaceAll('\\', '/')
  const windows = drive.test(base) || base.startsWith('//')
  if (!base.startsWith('/') && !windows) return []
  const root = base.replace(/\/+$/, '') + '/'
  const sources = new Map<string, FoldSource>()
  const edited = new Set<string>()
  const byCall = new Map<string, Receipt | null>()
  for (const row of stored) {
    if (!row.toolCallId || row.parentAgentId) continue
    // A duplicate call ID is ambiguous when the Task hasn't been rehydrated.
    byCall.set(row.toolCallId, byCall.has(row.toolCallId) ? null : row)
  }
  const add = (raw: unknown, action: FoldSource['action'], toolId: string, agentId?: string) => {
    const path = relativeFile(raw, root, windows)
    if (!path) return
    const key = windows ? path.toLowerCase() : path
    const file = sources.get(key)
    if (!file) sources.set(key, { path, action, toolId, ...(agentId ? { agentId } : {}) })
    else if (agentId && !edited.has(key)) {
      const readers = readersOf(file)
      if (!readers.includes(agentId)) file.readers = [...readers, agentId]
    }
    // Walking backwards, older reads predate this edit. Never attribute them to the later file.
    if (action === 'edit') edited.add(key)
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const call = items[i]!
    if (call.kind !== 'tool') continue
    if (call.name !== TASK_TOOL) {
      if (completed(call) && (call.name === 'Read' || call.name === 'Edit' || call.name === 'Write'))
        add(call.input?.file_path, call.name === 'Read' ? 'read' : 'edit', call.id)
      continue
    }
    // Only one-turn team readers share this workspace. Other delegates may run in isolated trees.
    const role = typeof call.input?.id === 'string' && teamRoleOf(call.input.id)
    if (!role || call.input.worktree || call.input.isolation || (call.input.subagent_type && call.input.subagent_type !== role)) continue
    const agent = call.agent
    if (agent && agent.role !== role) continue
    if (agent) {
      for (let j = agent.items.length - 1; j >= 0; j--) {
        const child = agent.items[j]!
        if (child.name === 'Read' && completed(child)) add(child.input?.file_path, 'read', call.id, agent.id)
      }
    }
    // Parent history does not retain child tool calls. Merge only the matching read receipts.
    const row = byCall.get(call.id)
    if (!row || (agent && row.id !== agent.id) || (row.role && row.role !== role) || !Array.isArray(row.readPaths)) continue
    for (const path of row.readPaths) add(path, 'read', call.id, row.id)
  }
  return [...sources.values()]
}
