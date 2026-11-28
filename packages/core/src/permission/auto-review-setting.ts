// BL-270c / BL-270e: Auto-review for ordinary chats, and the optional reviewer model, in
// ~/.ode/settings.json only (a project file cannot turn it on or pick the model).
import fs from 'node:fs'
import path from 'node:path'
import { userSettingsFile } from '../agents/role-models'
import { isProviderId } from '../provider'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/** `provider/model` of a known provider, or undefined if unset / junk (never throws). */
export function readAutoReviewModel(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const id = v.trim()
  const slash = id.indexOf('/')
  if (slash < 1) return undefined
  const prefix = id.slice(0, slash)
  const model = id.slice(slash + 1).trim()
  if (!model || !isProviderId(prefix)) return undefined
  return `${prefix}/${model}`
}

/** PUT body: null / '' clears the pick; a valid provider/model is kept; anything else is invalid. */
export function parseAutoReviewModelField(v: unknown): { ok: true; id?: string } | { ok: false } {
  if (v === null || v === '') return { ok: true }
  const id = readAutoReviewModel(v)
  return id ? { ok: true, id } : { ok: false }
}

export function saveAutoReviewSettings(home: string, p: { autoReview?: boolean; autoReviewModel?: string | null }): { autoReview?: boolean; autoReviewModel?: string } {
  if (p.autoReview !== undefined && typeof p.autoReview !== 'boolean') throw new Error('autoReview must be true or false')
  if (p.autoReviewModel !== undefined) {
    const m = parseAutoReviewModelField(p.autoReviewModel)
    if (!m.ok) throw new Error('autoReviewModel must be a provider/model or null')
  }
  const file = userSettingsFile(home)
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  if (p.autoReview !== undefined) s.autoReview = p.autoReview
  if (p.autoReviewModel !== undefined) {
    const m = parseAutoReviewModelField(p.autoReviewModel)
    if (!m.ok) throw new Error('autoReviewModel must be a provider/model or null')
    if (m.id) s.autoReviewModel = m.id
    else delete s.autoReviewModel
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return { ...(typeof s.autoReview === 'boolean' ? { autoReview: s.autoReview } : {}), ...(typeof s.autoReviewModel === 'string' ? { autoReviewModel: s.autoReviewModel } : {}) }
}

/** Write `autoReview` (true / false) in the user settings file; every other setting is kept. */
export function saveAutoReview(home: string, autoReview: boolean): boolean {
  return saveAutoReviewSettings(home, { autoReview }).autoReview === true
}
