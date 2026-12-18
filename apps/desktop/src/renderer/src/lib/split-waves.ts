import type { ChatItem } from '@ode/client'
import type { SplitBranchStates, SplitTaskState } from '@ode/core'
import { maskText } from './mask'
import { splitTasks } from './split-retries'
import { extendedRun, taskLimit } from './work-long'

/** Only compact, display-safe scheduling annotations belong on the folded leaves.
 * Never fall back to a worker prompt, worktree path, or attached report. */
export function waveLabel(text: unknown) {
  if (typeof text !== 'string') return ''
  return maskText(text).replace(/[a-zA-Z]:[\\/][^\s，。；]+|(?:~?\/|\\\\)[^\s，。；/]+[\\/][^\s，。；]*/gu, '…')
    .replace(/\s+/gu, ' ').trim().slice(0, 280)
}

export function waveNames(names: unknown) {
  return Array.isArray(names) ? names.slice(0, 6).map(waveLabel).filter(Boolean) : []
}

export function waveSources(task: SplitTaskState): string[] {
  return Array.isArray(task.from) ? task.from.filter(id => typeof id === 'string') : []
}

/** A header retry receives its original query, never its failed output. */
export function waveLinks(task: SplitTaskState) {
  const ids = waveSources(task)
  return task.recoveredFrom ? [...ids, task.recoveredFrom] : ids
}

export function activeWave(items?: ChatItem[]) {
  if (!items) return
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if ((item.kind === 'user' && !item.steered && !item.blocked) || (item.kind === 'auto-continue' && !item.skipped)) return
    if (item.kind !== 'tool' || (item.name !== 'Split' && item.name !== 'WorkTeam')) continue
    if (item.status === 'denied' || item.status === 'awaiting') return
    const tasks = splitTasks(item)
    const extended = extendedRun(item, tasks)
    const limit = taskLimit(!!extended)
    const rounds = item.name === 'WorkTeam' ? limit : 3
    if (!tasks.length || tasks.length > limit || !tasks.every(t => Number.isInteger(t.wave) && t.wave! >= 1 && t.wave! <= rounds)) return
    const wave = tasks.at(-1)!.wave!
    const current = tasks.filter(task => task.wave === wave)
    const prior = tasks.filter(task => task.wave! < wave)
    const planning = item.status === 'running' && tasks.some(task => task.review === 'planning' && !task.superseded)
    const work = item.name === 'WorkTeam'
    const exporting = work && item.status === 'running' && items.slice(i + 1).findLast(it => it.kind === 'tool' && (it.name === 'OfficeExport' || it.name === 'OfficePDF' || it.name === 'OfficeSlides' || it.name === 'OfficeGraphic'))
    const office = exporting && exporting.kind === 'tool' ? exporting.status : undefined
    const recovering = new Set(tasks.filter(t => t.recoveredFrom && (t.status === 'queued' || t.status === 'running')).map(t => t.recoveredFrom))
    const blocked = item.status === 'error' || !!item.isError ||
      tasks.some(task => !task.superseded && !recovering.has(task.id) && (task.status === 'failed' || task.status === 'interrupted' || task.review === 'blocked'))
    return { toolId: item.id, wave, tasks, current, prior, planning: planning && !office, ...(work ? { work, office, blocked, extended } : {}) }
  }
}

// A handoff is valid only with the exact original upstream, never a retry of
// that task. The server separately pins and checks the actual Git object IDs.
export function handoffState(
  originals: SplitTaskState[], selected: SplitTaskState[], pending: string[], snapshot?: SplitBranchStates,
) {
  const joined = new Set<string>()
  const missing = new Set<string>()
  const blocked = new Set<string>()
  for (const task of originals) {
    if (!task.branch || !pending.includes(task.branch)) continue
    // An included parent may itself have inherited another commit. Walk its
    // dependencies as the server does, including across a third round.
    const needed = new Set(waveSources(task))
    for (const id of needed) {
      const parent = originals.find(t => t.id === id)
      const branch = parent?.branch
      if (parent) for (const source of waveSources(parent)) needed.add(source)
      if (branch && selected.some(t => t.id === id && t.branch === branch)) {
        if (snapshot?.states[branch] === 'included') continue
        const index = pending.indexOf(branch)
        if (index >= 0 && index < pending.indexOf(task.branch)) {
          joined.add(task.branch)
          continue
        }
      }
      blocked.add(task.branch)
      missing.add(id)
    }
  }
  return { joined, missing, blocked }
}
