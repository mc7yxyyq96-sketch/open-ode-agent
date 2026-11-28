/**
 * BL-SKILLHUB: pluggable skill-store sources (browse / search / detail / install).
 * SkillHub (Tencent skillhub.cn) is the first source; more can register later.
 */
import type { SkillImportPreview } from './library'

/** one row in a store catalog / search result */
export interface SkillStoreListing {
  /** store-unique id (SkillHub: slug) */
  id: string
  name: string
  description: string
  version?: string
  author?: string
  category?: string
  downloads?: number
  stars?: number
  /** source badge shown in the UI */
  source: string
  iconUrl?: string
  homepage?: string
  /** paid / needs key / etc. for the card */
  labels?: Record<string, string>
}

export interface SkillStoreDetail extends SkillStoreListing {
  summary?: string
  changelog?: string
  installs?: number
  /** security / TRACE notes when the store provides them (Chinese text ok) */
  notes?: string[]
}

export interface SkillStoreBrowseResult {
  total: number
  items: SkillStoreListing[]
  /** next page (1-based); omitted when no more */
  page: number
  pageSize: number
}

export interface SkillStoreSearchOptions {
  query?: string
  category?: string
  page?: number
  pageSize?: number
  sortBy?: string
  order?: 'asc' | 'desc'
}

export interface SkillStoreInstallResult {
  name: string
  dir: string
  preview: SkillImportPreview
  /** e.g. skillhub:find-skill-skillhub@1.0.2 */
  from: string
}

/** a remote (or local) catalog the skills library can browse and install from */
export interface SkillStoreSource {
  /** stable id used in routes / CLI (`skillhub`) */
  id: string
  /** badge label (`SkillHub`) */
  label: string
  browse(o?: SkillStoreSearchOptions): Promise<SkillStoreBrowseResult>
  detail(id: string): Promise<SkillStoreDetail>
  /**
   * download into a temp skill folder, then run the existing import preview / import path
   * (preview first; scripts need confirmation at the UI / CLI layer)
   */
  previewInstall(id: string, o: { cwd: string; home?: string; version?: string }): Promise<{ preview: SkillImportPreview; stagingDir: string; from: string }>
  install(id: string, o: { cwd: string; home?: string; scope?: 'user' | 'project'; name?: string; force?: boolean; version?: string; stagingDir?: string }): Promise<SkillStoreInstallResult>
}

const registry = new Map<string, () => SkillStoreSource>()

export function registerSkillStore(id: string, factory: () => SkillStoreSource) {
  registry.set(id, factory)
}

export function skillStoreIds(): string[] {
  return [...registry.keys()]
}

export function getSkillStore(id: string): SkillStoreSource {
  const f = registry.get(id)
  if (!f) throw new SkillStoreError(`Unknown skill store "${id}".`)
  return f()
}

export class SkillStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SkillStoreError'
  }
}
