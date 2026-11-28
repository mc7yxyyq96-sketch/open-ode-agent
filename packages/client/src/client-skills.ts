// BL-395j: skill remove + trash (list / restore / delete for good) HTTP methods, kept out of client.ts (at its size cap).
import type { SkillRemoveResponse, SkillTrashResponse, SkillTrashRestoreResponse } from '@ode/server'
import { MemoryClientMethods } from './client-memory'

/** Skills trash methods; AgentClient implements `protected req()`. */
export abstract class SkillsClientMethods extends MemoryClientMethods {
  /** remove one of your skills; it goes to the trash (`trashed.id` restores it) */
  removeSkill(cwd: string, scope: 'user' | 'project', name: string) {
    return this.req<SkillRemoveResponse>('DELETE', `/api/skills/library?cwd=${encodeURIComponent(cwd)}&scope=${scope}&name=${encodeURIComponent(name)}`)
  }
  /** removed / replaced skills of your library and this project, newest first */
  skillTrash(cwd: string) {
    return this.req<SkillTrashResponse>('GET', `/api/skills/trash?cwd=${encodeURIComponent(cwd)}`)
  }
  /** put a trashed skill back where it was (refused when a skill of that name is there now) */
  restoreSkill(cwd: string, id: string) {
    return this.req<SkillTrashRestoreResponse>('POST', '/api/skills/trash/restore', { cwd, id })
  }
  /** delete one trash entry for good */
  purgeTrashedSkill(cwd: string, id: string) {
    return this.req<{ ok: true }>('DELETE', `/api/skills/trash?cwd=${encodeURIComponent(cwd)}&id=${encodeURIComponent(id)}`)
  }
}
