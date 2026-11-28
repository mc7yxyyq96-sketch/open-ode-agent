// BL-194: keep an open chat's memory / lessons switches in step with changes made in another window. Pure (unit-tested).

/**
 * BL-194: a live `session.updated` says memory / lessons are now different from what this view last knew (changed in
 * another window): the view re-reads the chat's switches. Older servers don't send them: never.
 */
export function learnChanged(seen: { memory?: boolean; experience?: boolean }, e: { memory?: boolean; experience?: boolean }): boolean {
  const differs = (a?: boolean, b?: boolean) => typeof b === 'boolean' && a !== b
  return differs(seen.memory, e.memory) || differs(seen.experience, e.experience)
}

/** BL-194: the memory / lessons fields of a session detail, with absent ones explicitly unset (so a removed override goes) */
export function learningOf<T extends { memory?: boolean; memoryOverride?: boolean; experience?: boolean; experienceOverride?: boolean; experienceBlockedByMemory?: boolean; learningSettings?: unknown }>(
  d: T,
): Pick<T, 'memory' | 'memoryOverride' | 'experience' | 'experienceOverride' | 'experienceBlockedByMemory' | 'learningSettings'> {
  return {
    memory: d.memory,
    memoryOverride: d.memoryOverride,
    experience: d.experience,
    experienceOverride: d.experienceOverride,
    experienceBlockedByMemory: d.experienceBlockedByMemory,
    learningSettings: d.learningSettings,
  } as Pick<T, 'memory' | 'memoryOverride' | 'experience' | 'experienceOverride' | 'experienceBlockedByMemory' | 'learningSettings'>
}
