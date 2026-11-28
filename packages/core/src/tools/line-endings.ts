/**
 * The agent's Edit / Write keep a file's line endings and BOM. A file saved on Windows (or by a Windows tool) breaks
 * lines with \r\n; the model reads it through Read, where the \r is invisible, and sends old_string / new_string / content
 * with plain \n. Matched byte for byte, every multi-line Edit of such a file said "old_string not found", a one-line
 * Edit that added lines left the file with mixed line ends, and Write turned the whole file into \n line ends (and
 * dropped a UTF-8 BOM), so git showed every line changed. Clean-room; the idea is the usual editor rule "keep the
 * file's own line breaks".
 */

/** does the file break lines mostly with \r\n? (mixed files: the more common break wins) */
export function crlfMostly(text: string): boolean {
  const crlf = text.split('\r\n').length - 1
  if (crlf === 0) return false
  return crlf > text.split('\n').length - 1 - crlf
}

/** text the model wrote with \n → the file's \r\n breaks (text that already has a \r is left as the model wrote it) */
export function toCrlf(s: string): string {
  return s.includes('\r') ? s : s.replace(/\n/g, '\r\n')
}

/**
 * The old / new strings an Edit should use on `text`: as given when they match, else (a \r\n file) with \r\n breaks.
 * new_string follows the file's breaks whenever the file is mostly \r\n, so an added line does not get a bare \n.
 */
export function editStrings(text: string, oldString: string, newString: string, count: (hay: string, needle: string) => number): { oldString: string; newString: string } {
  if (!crlfMostly(text)) return { oldString, newString }
  const converted = toCrlf(oldString)
  const old = converted !== oldString && count(text, converted) > 0 ? converted : oldString
  return { oldString: old, newString: toCrlf(newString) }
}

const BOM = '\uFEFF'

/** content for overwriting an existing file: the old file's \r\n breaks and BOM kept when the new text has neither */
export function writeContent(old: string | undefined, content: string): string {
  if (old === undefined) return content
  let out = crlfMostly(old) ? toCrlf(content) : content
  if (old.startsWith(BOM) && !out.startsWith(BOM)) out = BOM + out
  return out
}

/** a Read line without the \r of a \r\n break (the model never needs to type it back) */
export const readLine = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l)
