/**
 * The file tools' error lines (core tools/fs-errors.ts) in the UI language: no permission, a file in the path, a
 * folder where a file should be, a locked file, a read-only or full disk, a missing folder. Same rule shape as
 * core-text.ts (match the known English shape, re-fill the path); unknown text passes through.
 */
import { t as tr } from '../i18n'

type Rule = [RegExp, (m: RegExpMatchArray) => string]
const V = '(read|write|list)'
const act = (v: string) => tr(`file action: ${v}`)

export const FS_ERROR_LINES: Rule[] = [
  [new RegExp(`^Cannot ${V} (.+): part of the path is a file, not a folder\\.$`), (m) => tr('Cannot {action} {path}: part of the path is a file, not a folder.', { action: act(m[1]!), path: m[2]! })],
  [/^(.+) is a directory, not a file\. Write to a file path inside it\.$/, (m) => tr('{path} is a directory, not a file. Write to a file path inside it.', { path: m[1]! })],
  [new RegExp(`^Permission denied: cannot ${V} (.+)\\. This app is not allowed to \\1 it; check its permissions and owner(\\. Do not assume it is missing|, or whether it is read-only)\\.$`), (m) =>
    tr(m[3]!.startsWith(',') ? 'Permission denied: cannot {action} {path}. This app is not allowed to; check its permissions and owner, or whether it is read-only.' : 'Permission denied: cannot {action} {path}. This app is not allowed to; check its permissions and owner. It is not necessarily missing.', { action: act(m[1]!), path: m[2]! })],
  [new RegExp(`^Permission denied: cannot ${V} (.+)\\. This app is not allowed to \\1 it, or another program has it locked; check its permissions, or close that program\\.$`), (m) =>
    tr('Permission denied: cannot {action} {path}. This app is not allowed to, or another program has it locked; check its permissions, or close that program.', { action: act(m[1]!), path: m[2]! })],
  [/^(.+) is in use by another program, so it cannot be (changed|read) now\. Close that program \(or wait for it to finish\) and try again\.$/, (m) =>
    tr('{path} is in use by another program. Close that program (or wait for it to finish) and try again.', { path: m[1]! })],
  [new RegExp(`^Cannot ${V} (.+): the disk or folder is read-only\\.$`), (m) => tr('Cannot {action} {path}: the disk or folder is read-only.', { action: act(m[1]!), path: m[2]! })],
  [new RegExp(`^Cannot ${V} (.+): the disk is full\\. Free some space and try again\\.$`), (m) => tr('Cannot {action} {path}: the disk is full. Free some space and try again.', { action: act(m[1]!), path: m[2]! })],
  [/^Folder not found: (.+)$/, (m) => tr('Folder not found: {path}', { path: m[1]! })],
  [/^(.+) is a file, not a folder\. Use Read to read it\.$/, (m) => tr('{path} is a file, not a folder. Use Read to read it.', { path: m[1]! })],
]
