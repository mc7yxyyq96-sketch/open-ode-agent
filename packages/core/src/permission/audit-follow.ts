/**
 * BL-228: follow the permission audit log as it grows (`agent permissions log --follow`). A cheap poller: one stat per
 * call, then only the new bytes are read. Copes with the BL-097b rotation (the live file is renamed to
 * `permissions.1.jsonl` and a fresh one starts: the rest of the old file is read first), a truncated or deleted file,
 * a log that doesn't exist yet, and a line that is half written (kept until its newline arrives). Torn or foreign
 * lines are skipped, as in readPermissionAudit.
 */
import fs from 'node:fs'
import { openText } from '../enterprise/at-rest'
import { rotatedAuditPath, type PermissionAuditEntry } from './audit'

/** the identity used to drop an entry the backlog already showed */
export const auditEntryKey = (e: PermissionAuditEntry): string => `${e.sessionId}\u0000${e.toolCallId}\u0000${e.at}\u0000${e.outcome}`

const statOf = (file: string): fs.Stats | undefined => {
  try {
    return fs.statSync(file)
  } catch {
    return undefined
  }
}

/** most bytes read per poll (a huge burst is read over several polls) */
const CHUNK = 1024 * 1024

export class AuditTail {
  private ino: number | undefined
  private offset = 0
  private partial: Buffer = Buffer.alloc(0)
  private skip: Set<string> | undefined

  /**
   * Starts at the current end of `file` (only what is written from now on is returned), or at its beginning with
   * `fromStart`. `skip`: keys (auditEntryKey) of entries already shown; they are dropped once if they turn up.
   */
  constructor(
    readonly file: string,
    o: { fromStart?: boolean; skip?: Iterable<string> } = {},
  ) {
    const st = statOf(file)
    if (st) {
      this.ino = st.ino
      this.offset = o.fromStart ? 0 : st.size
    }
    if (o.skip) this.skip = new Set(o.skip)
  }

  /** drops these entries (auditEntryKey) if the next poll returns them — the backlog the caller already showed */
  skipOnce(keys: Iterable<string>): void {
    this.skip = new Set(keys)
  }

  /** the entries appended since the last call, oldest first */
  poll(): PermissionAuditEntry[] {
    const out: PermissionAuditEntry[] = []
    const st = statOf(this.file)
    if (!st || st.ino !== this.ino) {
      // rotated (or deleted): finish the old generation if it is the file we were reading
      if (this.ino !== undefined) {
        const old = rotatedAuditPath(this.file)
        const ost = statOf(old)
        if (ost && ost.ino === this.ino) this.drain(old, ost.size, out, true)
        else this.flushPartial(out)
      }
      this.ino = st?.ino
      this.offset = 0
      this.partial = Buffer.alloc(0)
      if (!st) return this.filter(out)
    } else if (st.size < this.offset) {
      // truncated in place: start over
      this.offset = 0
      this.partial = Buffer.alloc(0)
    }
    this.drain(this.file, st.size, out, false)
    return this.filter(out)
  }

  private drain(file: string, size: number, out: PermissionAuditEntry[], final: boolean) {
    while (this.offset < size) {
      const len = Math.min(CHUNK, size - this.offset)
      const buf = Buffer.alloc(len)
      let got = 0
      try {
        const fd = fs.openSync(file, 'r')
        try {
          got = fs.readSync(fd, buf, 0, len, this.offset)
        } finally {
          fs.closeSync(fd)
        }
      } catch {
        return
      }
      if (got <= 0) break
      this.offset += got
      this.take(buf.subarray(0, got), out)
      if (!final) break
    }
    if (final) this.flushPartial(out)
  }

  private take(chunk: Buffer, out: PermissionAuditEntry[]) {
    let data = this.partial.length ? Buffer.concat([this.partial, chunk]) : chunk
    let nl: number
    while ((nl = data.indexOf(0x0a)) >= 0) {
      parseLine(data.subarray(0, nl).toString('utf8'), out)
      data = data.subarray(nl + 1)
    }
    this.partial = Buffer.from(data)
  }

  private flushPartial(out: PermissionAuditEntry[]) {
    if (this.partial.length) parseLine(this.partial.toString('utf8'), out)
    this.partial = Buffer.alloc(0)
  }

  private filter(out: PermissionAuditEntry[]): PermissionAuditEntry[] {
    if (!this.skip) return out
    const skip = this.skip
    this.skip = undefined
    return out.filter((e) => !skip.has(auditEntryKey(e)))
  }
}

function parseLine(line: string, out: PermissionAuditEntry[]) {
  if (!line.trim()) return
  try {
    const e = JSON.parse(openText(line.trim())) as PermissionAuditEntry
    if (e && typeof e.tool === 'string' && typeof e.outcome === 'string' && typeof e.sessionId === 'string') out.push(e)
  } catch {}
}
