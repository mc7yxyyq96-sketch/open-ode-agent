/**
 * The edit history of harness evolution (what the proposer reads before suggesting the next step, and what the user
 * reviews): one JSON line per evaluated or refused candidate, each line encrypted on its own (`enc1:`), in
 * `~/.ode/harness-evolve/.evolve/history.jsonl` (mode 0600, outside the repo's tracked files).
 */
import fs from 'node:fs'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { assertEncryption } from '../selfimprove/common'
import { evolveStateDir } from './repo'
import type { Verdict } from './select'

export interface EditRecord {
  run: string
  round: number
  candidate: string
  at: string
  /** the file the edit changed */
  component: string
  hypothesis: string
  dS: number
  dC: number
  floor?: number
  verdict: Verdict
  reason: string
  /** the candidate's commit (accepted: now on evolve/main) */
  commit?: string
  usd?: number
}

const fileOf = (home: string) => path.join(evolveStateDir(home), 'history.jsonl')

export function appendHistory(home: string, rec: EditRecord): void {
  assertEncryption()
  fs.mkdirSync(evolveStateDir(home), { recursive: true, mode: 0o700 })
  fs.appendFileSync(fileOf(home), `${sealText(JSON.stringify(rec))}\n`, { mode: 0o600 })
}

/** oldest first; lines that cannot be read (another key) are skipped */
export function readHistory(home: string): EditRecord[] {
  const f = fileOf(home)
  if (!fs.existsSync(f)) return []
  const out: EditRecord[] = []
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue
    try {
      out.push(JSON.parse(openText(l)))
    } catch {
      /* skipped */
    }
  }
  return out
}
