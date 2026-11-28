// BL-342-p15: memory / lesson notice rows of the chat state (moved verbatim from state.ts; state.ts re-exports them)
export type MemorySuggestedItem = { id: string; text: string; scope: 'user' | 'project'; kind: 'preference' | 'fact'; confidence: number; seen: number; created: boolean }
/** BL-196/197: a lesson retired automatically because chats that used it kept getting stuck */
export type ExperienceRetiredItem = { id: string; kind: 'rule' | 'skill'; title: string; failed: number; ok: number; reason: string }
/** BL-198/199: a lesson that changed while a turn worked; the next step follows the new set */
export type ExperienceRefreshedItem = { id: string; title: string; change: 'retired' | 'deleted' | 'edited' | 'approved' | 'removed' }
/** BL-200/201: a saved memory that changed while a turn worked; the next step uses the new set */
export type MemoryRefreshedItem = { id: string; text: string; scope: 'user' | 'project'; change: 'added' | 'edited' | 'forgotten' | 'removed' }
/** BL-201: fold memory changes into one row — the latest change wins; added-then-forgotten cancels, added-then-edited stays added */
export function foldMemoryRefreshed(prev: readonly MemoryRefreshedItem[], next: readonly MemoryRefreshedItem[]): MemoryRefreshedItem[] {
  const out = [...prev]
  for (const i of next) {
    const at = out.findIndex((x) => x.id === i.id)
    const was = at >= 0 ? out[at] : undefined
    if (at >= 0) out.splice(at, 1)
    if (was?.change === 'added' && (i.change === 'forgotten' || i.change === 'removed')) continue
    out.push(was?.change === 'added' && i.change === 'edited' ? { ...i, change: 'added' } : i)
  }
  return out
}
/** BL-242: a saved retired / changed-lesson row (core's session meta.lessonNotices entry) */
export type SavedLessonNotice =
  | { index: number; type: 'retired'; items: ExperienceRetiredItem[] }
  | { index: number; type: 'refreshed'; items: ExperienceRefreshedItem[] }
  /** BL-244: saved memories changed while it worked */
  | { index: number; type: 'memory'; items: MemoryRefreshedItem[] }
  /** BL-244: memory / lessons switched for the chat while it worked */
  | { index: number; type: 'switched'; memory: boolean; experience: boolean; changed: Array<'memory' | 'experience'>; memories: number; lessons: number }
export type ExperienceRecordedItem = { id: string; kind: 'rule' | 'skill'; title: string; status: 'candidate' | 'active' | 'retired'; runs: number; ready: boolean; created: boolean }
