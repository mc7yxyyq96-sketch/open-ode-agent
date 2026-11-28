// BL-382a / BL-386: the skills library API (layers, create, edit, from-chat, import, export; types only, re-exported by protocol.ts)
import type { SkillImportPreview, SkillLayer } from '@ode/core'

export type { SkillImportPreview, SkillLayer }

/** one row of GET /api/skills/library?cwd= */
export interface LibrarySkillSummary {
  name: string
  description: string
  /** SKILL.md path; empty for a built-in skill that is switched off */
  path: string
  layer: SkillLayer
  /** a skill of the same name from this higher layer is what the agent gets */
  shadowedBy?: SkillLayer
  /** built-in skills only */
  enabled: boolean
  /** you can delete it from the library (your own `.ode/skills` folders) */
  removable: boolean
  /** you can edit it in place (your own `.ode/skills` folders) */
  editable: boolean
  /** frontmatter / built-in version */
  version?: number
  /** ISO time of last edit (user/project) */
  updatedAt?: string
}
export interface SkillLibraryResponse {
  skills: LibrarySkillSummary[]
  /** skill folders of other agents (Codex, OpenCode) that are not here yet */
  importable: Array<{ name: string; description: string; dir: string; from: string }>
}

/** POST /api/skills/library */
export interface SkillCreateBody {
  cwd: string
  scope: 'user' | 'project'
  name: string
  description: string
  body: string
}
/** PUT /api/skills/library — edit in place (BL-386); bumps version */
export interface SkillEditBody {
  cwd: string
  scope: 'user' | 'project'
  name: string
  description?: string
  body?: string
  /** rename the skill folder (and frontmatter name) */
  newName?: string
}
/** GET /api/skills/library/item — one editable skill for the form */
export interface SkillDetailResponse {
  name: string
  description: string
  body: string
  scope: 'user' | 'project'
  path: string
  dir: string
  version: number
  updatedAt?: string
}
/** GET /api/skills/library/view — any layer body for the phone/desktop viewer (BL-388) */
export interface SkillViewResponse {
  name: string
  description: string
  body: string
  layer: SkillLayer
  enabled: boolean
  editable: boolean
  scope?: 'user' | 'project'
  version?: number
  updatedAt?: string
}
/** POST /api/skills/from-chat — draft (and optionally create) a skill from chat text */
export interface SkillFromChatBody {
  cwd: string
  scope?: 'user' | 'project'
  /** selected text or the last assistant reply */
  text: string
  name?: string
  description?: string
  /** when true, write the skill; when false / omitted, only return the draft */
  save?: boolean
  force?: boolean
}
export interface SkillFromChatResponse {
  draft: { name: string; description: string; body: string }
  /** present when save was true */
  saved?: { path: string; name: string; version: number; updatedAt: string }
}
/** POST /api/skills/import/preview and /api/skills/import (`src` = a skill folder or its SKILL.md; absolute or ~/…) */
export interface SkillImportBody {
  cwd: string
  src: string
  scope?: 'user' | 'project'
  name?: string
  force?: boolean
}
/** POST /api/skills/export */
export interface SkillExportBody {
  cwd: string
  name: string
  dest: string
  force?: boolean
}
/** DELETE /api/skills/library?cwd=&scope=&name= and PUT /api/skills/builtin/:name {enabled} */
export interface SkillBuiltinBody {
  enabled: boolean
}
/** BL-395g: PUT /api/skills/builtin {names, enabled} — switch several built-ins in one save (max SKILL_BUILTIN_BULK_MAX) */
export interface SkillBuiltinBulkBody {
  names: string[]
  enabled: boolean
}
export const SKILL_BUILTIN_BULK_MAX = 100

/** BL-395j: one row of GET /api/skills/trash?cwd= (your skills + this project's; newest first) */
export interface SkillTrashEntry {
  id: string
  name: string
  description: string
  scope: 'user' | 'project'
  removedAt: string
  /** removed with Remove, or replaced by an import / Save as skill of the same name */
  reason: 'removed' | 'replaced'
  files: number
}
export interface SkillTrashResponse {
  items: SkillTrashEntry[]
  /** entries kept at most / days kept */
  max: number
  days: number
}
/** DELETE /api/skills/library reply: what went to the trash (absent for a symlinked skill, which is only unlinked) */
export interface SkillRemoveResponse {
  ok: true
  trashed?: { id: string; name: string }
}
/** POST /api/skills/trash/restore */
export interface SkillTrashRestoreBody {
  cwd: string
  id: string
}
export interface SkillTrashRestoreResponse {
  name: string
  scope: 'user' | 'project'
}


/** BL-SKILLHUB store API types (also defined in skill-store-routes.ts) */
