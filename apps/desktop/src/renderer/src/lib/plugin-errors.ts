/**
 * BL-107b slice 5: plugin / marketplace errors come from @ode/core as English text (the CLI prints
 * the same messages). The desktop shows them in the UI language by matching the known shapes and
 * re-filling the pieces (names, paths, git output) into a translated sentence. Anything unknown is
 * shown as is, so a new core message never disappears.
 */
import { t as tr } from '../i18n'

type Rule = [RegExp, (m: RegExpMatchArray) => string]

const RULES: Rule[] = [
  [/^(\S+) is already installed \(use update, or --force to replace it\)$/, (m) => tr('{name} is already installed (use Update, or replace it)', { name: m[1] })],
  [/^(\S+) is not installed$/, (m) => tr('{name} is not installed', { name: m[1] })],
  [/^No plugin folder at ([\s\S]+)$/, (m) => tr('No plugin folder at {path}', { path: m[1] })],
  [/^No plugin manifest in (.+) \(expected (.+)\)$/, (m) => tr('No plugin manifest in {path} (expected {files})', { path: m[1], files: m[2] })],
  [/^Invalid JSON in (.+?): ([\s\S]+)$/, (m) => tr('Invalid JSON in {file}: {why}', { file: m[1], why: m[2] })],
  [/^Digest mismatch for (\S+): expected (\S+), got (\S+)$/, (m) => tr('Digest mismatch for {name}: expected {expected}, got {actual}', { name: m[1], expected: m[2], actual: m[3] })],
  [/^The marketplace lists (\S+), but its plugin\.json is named (\S+)$/, (m) => tr('The marketplace lists {listed}, but its plugin.json is named {actual}', { listed: m[1], actual: m[2] })],
  [/^Refusing git source ([\s\S]+)$/, (m) => tr('Refusing git source {source}', { source: m[1] })],
  [/^Invalid ref ([\s\S]+)$/, (m) => tr('Invalid ref {ref}', { ref: m[1] })],
  [/^Give a plugin folder or a git URL$/, () => tr('Give a plugin folder or a git URL')],
  [/^(\S+) ships no hooks$/, (m) => tr('{name} ships no hooks', { name: m[1] })],
  [/^(\S+) changed since you reviewed it \(now (.+?)\); review its hooks again$/, (m) => tr('{name} changed since you reviewed it (now {digest}); review its hooks again', { name: m[1], digest: m[2] })],
  [/^(\S+) has no skill "(.+)" \(skills: (.*)\)$/, (m) => tr('{name} has no skill “{skill}” (skills: {list})', { name: m[1], skill: m[2], list: m[3] })],
  [/^(\S+) can't be trusted while it is (\S+?)(?:: ([\s\S]+))?$/, (m) => (m[3] ? tr('{name} can’t be trusted while it is {status}: {problem}', { name: m[1], status: m[2], problem: m[3] }) : tr('{name} can’t be trusted while it is {status}', { name: m[1], status: m[2] }))],
  [/^No marketplace named (\S+) \(add it with: .+\)$/, (m) => tr('No marketplace named {name} (add it first)', { name: m[1] })],
  [/^No marketplace named (\S+)$/, (m) => tr('No marketplace named {name}', { name: m[1] })],
  [/^A marketplace named (\S+) is already added \(use --force to replace it\)$/, (m) => tr('A marketplace named {name} is already added (replace it to update it)', { name: m[1] })],
  [/^No marketplace folder at ([\s\S]+)$/, (m) => tr('No marketplace folder at {path}', { path: m[1] })],
  [/^No marketplace\.json in (.+) \(looked for (.+)\)$/, (m) => tr('No marketplace.json in {path} (looked for {files})', { path: m[1], files: m[2] })],
  [/^(\S+) has no plugin named (\S+) \(it lists (.+)\)$/, (m) => tr('{market} has no plugin named {name} (it lists {list})', { market: m[1], name: m[2], list: m[3] })],
  [/^(\S+) has no plugin named (\S+)$/, (m) => tr('{market} has no plugin named {name}', { market: m[1], name: m[2] })],
  [/^(\S+) lists (\S+) but it can't be used: ([\s\S]+)$/, (m) => tr('{market} lists {name} but it can’t be used: {why}', { market: m[1], name: m[2], why: m[3] })],
  [/^(.+) now publishes a marketplace named (\S+); remove (\S+) and add it again$/, (m) => tr('{source} now publishes a marketplace named {name}; remove {old} and add it again', { source: m[1], name: m[2], old: m[3] })],
  [/^git (\S+(?: @ \S+)?): ([\s\S]+)$/, (m) => tr('git could not fetch {source}: {why}', { source: m[1], why: m[2] })],
]

/** Translate a known plugin / marketplace error; unknown text passes through unchanged. */
export function pluginError(msg: string | undefined | null): string {
  if (!msg) return msg ?? ''
  const s = msg.trim()
  for (const [re, fill] of RULES) {
    const m = s.match(re)
    if (m) return fill(m)
  }
  return msg
}
