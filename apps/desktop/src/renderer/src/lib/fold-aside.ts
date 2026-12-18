import { maskOutput, maskCommand } from './mask'
import { sideToComposer, SIDE_MAX_QUESTION, type SideMsg } from './side-chat'

export const FOLD_QUOTE_MAX = 1200
const replyBody = '.thread .msg.assistant[data-reply]:not(.live) > .md:not(.streaming)'
const excluded = [
  '.user', '.tool', '.approval', '.question', '.codeblock', '.dl-reply-actions', '.sensitive',
  '[class^="approval-"]', '[class*=" approval-"]', '[class^="tool-"]', '[class*=" tool-"]',
  '[data-sensitive]', '[data-private]', '[hidden]', '[aria-hidden="true"]', '[inert]', '[contenteditable]',
  '[role="button"]', 'button', 'input', 'textarea', 'select', 'a', 'pre', 'code', 'script', 'style', 'svg', 'img',
].join(',')
const elementOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
const safeText = (text: string) =>
  !/\[REDACTED\]|-----BEGIN [\w ]*PRIVATE KEY-----|(?:authorization|password|api[_-]?key|口令|密钥|密码)\s*[:=：]/i.test(text)
  && maskOutput(text) === text && maskCommand(text) === text

/** Only plain prose in one finished assistant reply. A range can span controls even if both ends are safe. */
export function foldQuote(scroller: HTMLElement, range: Range): string | undefined {
  if (range.collapsed) return
  const start = elementOf(range.startContainer)
  const end = elementOf(range.endContainer)
  const body = start?.closest(replyBody)
  if (!body || body !== end?.closest(replyBody) || body.closest('.transcript') !== scroller) return
  if (start?.closest(excluded) || end?.closest(excluded)) return
  const common = elementOf(range.commonAncestorContainer)
  if (!common || Array.from(common.querySelectorAll(excluded)).some(el => range.intersectsNode(el))) return
  const text = range.toString().trim()
  if (!text || text.length > FOLD_QUOTE_MAX || !safeText(text)) return
  // Selecting only the value of a credential must not bypass the name-based rules.
  for (const block of new Set([start?.closest('p, li, td, th'), end?.closest('p, li, td, th')])) {
    if (!block) continue
    const context = block.textContent ?? ''
    if (context.length > 16000 || !safeText(context)) return
  }
  return text
}

export function foldQuestion(quote: string, draft: string): string | undefined {
  if (!draft.trim() || !quote.trim() || quote.length > FOLD_QUOTE_MAX || !safeText(quote)) return
  const question = sideToComposer(quote) + draft.trim()
  return question.length <= SIDE_MAX_QUESTION ? question : undefined
}

/** Don't mirror a previous or unrelated side chat in the inline note. */
export function foldAnswer(msgs: SideMsg[], request?: { index: number; question: string }) {
  if (!request) return
  const user = msgs[request.index]
  const answer = msgs[request.index + 1]
  if (user?.role === 'user' && user.text === request.question && answer?.role === 'assistant') return answer
}
