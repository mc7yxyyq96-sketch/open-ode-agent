import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { fileErrorText } from './fs-errors'
import { writeContent } from './line-endings'
import { externalModifyError, markFileWritten } from './read-state'
import { replaceFile } from './safe-write'
import { defineTool, truncate, type ToolContext } from './types'
import { rel, resolvePath, simpleDiff } from './util'

export const APPLY_PATCH_TOOL = 'ApplyPatch'

/** OpenCode-style model routing: offer `ApplyPatch` natively to OpenAI GPT-5/6, o-series, and Codex models. */
export function usesApplyPatchModel(modelId: string | undefined): boolean {
  if (!modelId) return false
  return /(?:^|\/|:)(?:gpt-[56789]|gpt-\d{2}|o[134](?:-|$)|codex)/i.test(modelId.trim())
}

export interface PatchHunkLine {
  op: ' ' | '-' | '+'
  text: string
}

export interface PatchHunk {
  header?: string
  lines: PatchHunkLine[]
}

export type PatchFileOp =
  | { kind: 'add'; path: string; content: string }
  | { kind: 'delete'; path: string }
  | { kind: 'update'; path: string; moveTo?: string; hunks: PatchHunk[] }

function parseV4APatch(raw: string): PatchFileOp[] | { error: string } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const begin = lines.findIndex((l) => l.trim() === '*** Begin Patch')
  const end = lines.findIndex((l, idx) => idx > begin && l.trim() === '*** End Patch')
  const body = begin >= 0 ? lines.slice(begin + 1, end >= 0 ? end : lines.length) : lines
  const ops: PatchFileOp[] = []
  let i = 0
  while (i < body.length) {
    const line = body[i]!
    if (!line.trim()) {
      i++
      continue
    }
    if (line.startsWith('*** Add File:')) {
      const filePath = line.slice('*** Add File:'.length).trim()
      if (!filePath) return { error: 'Add File header is missing a path.' }
      i++
      const added: string[] = []
      while (i < body.length && !body[i]!.startsWith('*** ')) {
        const cur = body[i]!
        if (!cur.startsWith('+')) return { error: `Add File (${filePath}): expected '+' line, got: ${cur.slice(0, 80)}` }
        added.push(cur.slice(1))
        i++
      }
      ops.push({ kind: 'add', path: filePath, content: added.length ? `${added.join('\n')}\n` : '' })
      continue
    }
    if (line.startsWith('*** Delete File:')) {
      const filePath = line.slice('*** Delete File:'.length).trim()
      if (!filePath) return { error: 'Delete File header is missing a path.' }
      ops.push({ kind: 'delete', path: filePath })
      i++
      continue
    }
    if (line.startsWith('*** Update File:')) {
      const filePath = line.slice('*** Update File:'.length).trim()
      if (!filePath) return { error: 'Update File header is missing a path.' }
      i++
      let moveTo: string | undefined
      if (i < body.length && body[i]!.startsWith('*** Move to:')) {
        moveTo = body[i]!.slice('*** Move to:'.length).trim()
        if (!moveTo) return { error: `Update File (${filePath}): Move to header is missing a path.` }
        i++
      }
      const hunks: PatchHunk[] = []
      let curHunk: PatchHunk | undefined
      while (i < body.length && !body[i]!.startsWith('*** ')) {
        const cur = body[i]!
        if (cur === '*** End of File') {
          i++
          continue
        }
        if (cur.startsWith('@@')) {
          curHunk = { header: cur.slice(2).trim(), lines: [] }
          hunks.push(curHunk)
          i++
          continue
        }
        const prefix = cur[0]
        if (prefix === ' ' || prefix === '-' || prefix === '+') {
          if (!curHunk) {
            curHunk = { lines: [] }
            hunks.push(curHunk)
          }
          curHunk.lines.push({ op: prefix, text: cur.slice(1) })
          i++
          continue
        }
        if (cur === '') {
          if (curHunk) curHunk.lines.push({ op: ' ', text: '' })
          i++
          continue
        }
        return { error: `Update File (${filePath}): invalid patch line: ${cur.slice(0, 80)}` }
      }
      ops.push({ kind: 'update', path: filePath, ...(moveTo ? { moveTo } : {}), hunks })
      continue
    }
    return { error: `Unexpected patch header: ${line.slice(0, 80)}` }
  }
  if (!ops.length) return { error: 'Patch contains no file operations.' }
  return ops
}

function stripDiffPrefix(p: string): string {
  const clean = p.split('\t')[0]!.trim()
  if (clean === '/dev/null') return clean
  return clean.replace(/^[ab]\//, '')
}

function parseUnifiedPatch(raw: string): PatchFileOp[] | { error: string } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const ops: PatchFileOp[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.startsWith('--- ')) {
      i++
      continue
    }
    const oldPath = stripDiffPrefix(line.slice(4))
    if (i + 1 >= lines.length || !lines[i + 1]!.startsWith('+++ ')) {
      return { error: `Unified diff missing '+++' header after: ${line.slice(0, 80)}` }
    }
    const newPath = stripDiffPrefix(lines[i + 1]!.slice(4))
    i += 2
    const hunks: PatchHunk[] = []
    let curHunk: PatchHunk | undefined
    while (i < lines.length && !lines[i]!.startsWith('--- ') && !lines[i]!.startsWith('diff --git ')) {
      const cur = lines[i]!
      if (cur.startsWith('@@')) {
        const hdr = /^@@[^@]*@@\s*(.*)$/.exec(cur)?.[1] ?? ''
        curHunk = { ...(hdr ? { header: hdr } : {}), lines: [] }
        hunks.push(curHunk)
        i++
        continue
      }
      if (cur.startsWith('\\ No newline at end of file')) {
        i++
        continue
      }
      const prefix = cur[0]
      if (curHunk && (prefix === ' ' || prefix === '-' || prefix === '+')) {
        curHunk.lines.push({ op: prefix, text: cur.slice(1) })
        i++
        continue
      }
      if (!cur.trim() && !curHunk) {
        i++
        continue
      }
      if (curHunk && cur === '') {
        curHunk.lines.push({ op: ' ', text: '' })
        i++
        continue
      }
      break
    }
    if (oldPath === '/dev/null' && newPath !== '/dev/null') {
      const added = hunks.flatMap((h) => h.lines.filter((l) => l.op !== '-').map((l) => l.text))
      ops.push({ kind: 'add', path: newPath, content: added.length ? `${added.join('\n')}\n` : '' })
    } else if (newPath === '/dev/null' && oldPath !== '/dev/null') {
      ops.push({ kind: 'delete', path: oldPath })
    } else {
      const moveTo = oldPath !== newPath ? newPath : undefined
      ops.push({ kind: 'update', path: oldPath, ...(moveTo ? { moveTo } : {}), hunks })
    }
  }
  if (!ops.length) return { error: 'Could not parse patch (expected `*** Begin Patch` V4A format or `--- a/...` unified diff).' }
  return ops
}

export function parsePatch(raw: string): PatchFileOp[] | { error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { error: 'Patch is empty.' }
  if (/^\*\*\* (?:Begin Patch|(?:Update|Add|Delete) File:)/m.test(trimmed)) return parseV4APatch(trimmed)
  return parseUnifiedPatch(trimmed)
}

function findSubsequence(lines: readonly string[], pattern: readonly string[], fromIndex: number, mode: 'exact' | 'trimEnd' | 'trim'): number {
  if (!pattern.length) return Math.min(fromIndex, lines.length)
  const eq =
    mode === 'exact'
      ? (a: string, b: string) => a === b
      : mode === 'trimEnd'
        ? (a: string, b: string) => a.trimEnd() === b.trimEnd()
        : (a: string, b: string) => a.trim() === b.trim()
  for (let pass = 0; pass < 2; pass++) {
    const start = pass === 0 ? fromIndex : 0
    const end = pass === 0 ? lines.length - pattern.length : Math.min(fromIndex - 1, lines.length - pattern.length)
    for (let i = start; i <= end; i++) {
      let ok = true
      for (let j = 0; j < pattern.length; j++) {
        if (!eq(lines[i + j]!, pattern[j]!)) {
          ok = false
          break
        }
      }
      if (ok) return i
    }
  }
  return -1
}

export function applyHunksToText(original: string, hunks: readonly PatchHunk[], fileLabel: string): string | { error: string } {
  if (!hunks.length) return original
  const hasTrailingNewline = original.endsWith('\n')
  const norm = original.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = norm === '' ? [] : norm.replace(/\n$/, '').split('\n')
  let cursor = 0
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi]!
    const expected = h.lines.filter((l) => l.op !== '+').map((l) => l.text)
    const replacement = h.lines.filter((l) => l.op !== '-').map((l) => l.text)
    if (h.header && cursor < lines.length) {
      const anchorIdx = lines.findIndex((l, idx) => idx >= cursor && l.includes(h.header!))
      if (anchorIdx >= 0) cursor = anchorIdx
    }
    let at = findSubsequence(lines, expected, cursor, 'exact')
    if (at < 0) at = findSubsequence(lines, expected, cursor, 'trimEnd')
    if (at < 0) at = findSubsequence(lines, expected, cursor, 'trim')
    if (at < 0) {
      const sample = expected.slice(0, 3).join(' / ')
      return { error: `Failed to match hunk ${hi + 1} in ${fileLabel}${sample ? ` (near: ${sample.slice(0, 100)})` : ''}. Read ${fileLabel} and retry.` }
    }
    lines.splice(at, expected.length, ...replacement)
    cursor = at + replacement.length
  }
  const joined = lines.join('\n') + (hasTrailingNewline || lines.length > 0 ? '\n' : '')
  return writeContent(original, joined)
}

function patchTargetPaths(rawPatch: string, cwd: string): string[] {
  const parsed = parsePatch(rawPatch)
  if ('error' in parsed) return []
  const set = new Set<string>()
  for (const op of parsed) {
    set.add(resolvePath(cwd, op.path))
    if (op.kind === 'update' && op.moveTo) set.add(resolvePath(cwd, op.moveTo))
  }
  return [...set]
}

interface PlannedPatchOp {
  op: PatchFileOp
  abs: string
  moveAbs?: string
  before?: string
  after?: string
}

async function planPatch(rawPatch: string, ctx: ToolContext): Promise<PlannedPatchOp[] | { error: string }> {
  const parsed = parsePatch(rawPatch)
  if ('error' in parsed) return parsed
  const planned: PlannedPatchOp[] = []
  const staged = new Map<string, string | null>()
  const readCurrent = async (abs: string, label: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    if (staged.has(abs)) {
      const cur = staged.get(abs)
      return cur === null ? { ok: false, error: `File not found: ${label}` } : { ok: true, text: cur! }
    }
    try {
      return { ok: true, text: await fs.readFile(abs, 'utf8') }
    } catch (e) {
      return { ok: false, error: fileErrorText(e, label, 'read') }
    }
  }
  for (const op of parsed) {
    const abs = resolvePath(ctx.cwd, op.path)
    const denied = ctx.editDenied?.(abs)
    if (denied) return { error: `Permission denied for ${op.path}: ${denied}` }
    if (op.kind === 'add') {
      const stagedVal = staged.get(abs)
      const exists = stagedVal !== undefined ? stagedVal !== null : await fs.stat(abs).then(() => true, () => false)
      if (exists && !staged.has(abs)) {
        const modErr = externalModifyError(ctx, abs, op.path)
        if (modErr) return { error: modErr }
      }
      const old = stagedVal !== undefined ? (stagedVal ?? undefined) : exists ? await fs.readFile(abs, 'utf8').catch(() => undefined) : undefined
      const after = writeContent(old, op.content)
      staged.set(abs, after)
      planned.push({ op, abs, before: old, after })
    } else if (op.kind === 'delete') {
      if (!staged.has(abs)) {
        const modErr = externalModifyError(ctx, abs, op.path)
        if (modErr) return { error: modErr }
      }
      const cur = await readCurrent(abs, op.path)
      if (!cur.ok) return { error: cur.error }
      staged.set(abs, null)
      planned.push({ op, abs, before: cur.text })
    } else {
      if (!staged.has(abs)) {
        const modErr = externalModifyError(ctx, abs, op.path)
        if (modErr) return { error: modErr }
      }
      const cur = await readCurrent(abs, op.path)
      if (!cur.ok) return { error: cur.error }
      const moveAbs = op.moveTo ? resolvePath(ctx.cwd, op.moveTo) : undefined
      if (moveAbs) {
        const moveDenied = ctx.editDenied?.(moveAbs)
        if (moveDenied) return { error: `Permission denied for ${op.moveTo}: ${moveDenied}` }
      }
      const next = applyHunksToText(cur.text, op.hunks, op.path)
      if (typeof next !== 'string') return next
      if (moveAbs && moveAbs !== abs) {
        staged.set(abs, null)
        staged.set(moveAbs, next)
      } else {
        staged.set(abs, next)
      }
      planned.push({ op, abs, ...(moveAbs ? { moveAbs } : {}), before: cur.text, after: next })
    }
  }
  return planned
}

export const applyPatchTool = defineTool({
  name: APPLY_PATCH_TOOL,
  kind: 'edit',
  description:
    'Apply a multi-hunk or multi-file patch in `*** Begin Patch` (Add/Update/Delete/Move File) or unified diff (`--- a/...`, `+++ b/...`) format. Validates all hunks before writing atomically.',
  inputSchema: z.object({
    patch: z.string().describe('Patch text (`*** Begin Patch ... *** End Patch` or unified diff)'),
  }),
  subject: (i, ctx) => {
    const paths = patchTargetPaths(i.patch, ctx.cwd)
    return { tool: APPLY_PATCH_TOOL, kind: 'edit', paths: paths.length ? paths : [ctx.cwd] }
  },
  async preview(i, ctx) {
    const planned = await planPatch(i.patch, ctx)
    if ('error' in planned) return `ApplyPatch (${planned.error})`
    return planned
      .map((p) => {
        if (p.op.kind === 'delete') return `Delete ${rel(ctx.cwd, p.abs)}`
        const target = p.moveAbs ? `${rel(ctx.cwd, p.abs)} → ${rel(ctx.cwd, p.moveAbs)}` : rel(ctx.cwd, p.abs)
        return `${target}\n${simpleDiff(p.before ?? '', p.after ?? '')}`
      })
      .join('\n\n')
      .slice(0, 4_000)
  },
  async execute(i, ctx) {
    const planned = await planPatch(i.patch, ctx)
    if ('error' in planned) return { output: planned.error, isError: true }
    const allPaths = planned.flatMap((p) => (p.moveAbs ? [p.abs, p.moveAbs] : [p.abs]))
    ctx.editing?.(allPaths)
    const summaries: string[] = []
    try {
      for (const p of planned) {
        if (p.op.kind === 'delete') {
          await fs.unlink(p.abs)
          ctx.readFiles.delete(p.abs)
          summaries.push(`Deleted ${rel(ctx.cwd, p.abs)}`)
          continue
        }
        const dest = p.moveAbs ?? p.abs
        await fs.mkdir(path.dirname(dest), { recursive: true })
        await replaceFile(dest, p.after!)
        if (p.moveAbs && p.moveAbs !== p.abs) {
          await fs.unlink(p.abs)
          ctx.readFiles.delete(p.abs)
        }
        markFileWritten(ctx, dest)
        const label = p.moveAbs ? `Moved ${rel(ctx.cwd, p.abs)} → ${rel(ctx.cwd, dest)}` : `${p.op.kind === 'add' ? 'Added' : 'Updated'} ${rel(ctx.cwd, dest)}`
        const diff = simpleDiff(p.before ?? '', p.after!)
        summaries.push(diff ? `${label}\n${diff}` : label)
      }
    } catch (e: any) {
      return { output: `ApplyPatch failed: ${e?.message ?? e}`, isError: true }
    }
    return { output: truncate(summaries.join('\n\n')) }
  },
})
