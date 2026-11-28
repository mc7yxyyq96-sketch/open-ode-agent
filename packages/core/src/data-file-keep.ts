/**
 * Keep a damaged data file before it is written over. The stores under ~/.ode (schedules.json, memory.json,
 * connections.json) read a file they cannot parse as empty, so the app still opens. But the next save then wrote the
 * whole store from that empty list: one typo while hand-editing schedules.json, a sync tool's half copy or a disk
 * error, and the next routine created (or the next memory learned in the background) replaced every routine / memory
 * the user had, with nothing left to recover from. `keepUnreadableJson` is called just before such a save: when the
 * file is there, has text in it and is not JSON, it is renamed to `<file>.unreadable-<time>` next to it (never deleted;
 * a later bad file never replaces one already kept) so the user can still fix it by hand and copy it back.
 */
import fs from 'node:fs'
import { readSettingsText } from './settings-text'
import { isSealed, openText } from './enterprise/at-rest'

export type UnreadableKept = { movedTo: string; reason: string }

export function keepUnreadableJson(file: string, now = new Date(), check?: (data: unknown) => string | undefined): UnreadableKept | undefined {
  let text: string
  try {
    text = readSettingsText(file)
  } catch {
    return undefined // no file (or not readable at all): nothing to keep
  }
  if (!text.trim()) return undefined // an empty file holds nothing to lose
  // encrypted with a key we don't have (or another key): never set it aside to be written over — fail the save instead
  if (isSealed(text.trim())) text = openText(text.trim())
  let reason: string | undefined
  try {
    // `check` (optional): valid JSON that is not the shape the store writes would be read as empty too, so it is kept the same way
    const data = JSON.parse(text)
    reason = check ? check(data) : undefined
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e)
  }
  if (reason === undefined) return undefined
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  let movedTo = `${file}.unreadable-${stamp}`
  for (let n = 2; fs.existsSync(movedTo); n++) movedTo = `${file}.unreadable-${stamp}-${n}`
  fs.renameSync(file, movedTo)
  return { movedTo, reason }
}

/** a stored JSON file's text, whatever editor saved it (a UTF-8 / UTF-16 BOM is not a reason to read it as empty) */
export const readDataJson = (file: string): any => JSON.parse(openText(readSettingsText(file).trim()))
