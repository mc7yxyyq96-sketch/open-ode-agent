/**
 * A refused model request in plain words (core model-errors.ts) in the UI language: the chat is longer than the
 * model takes (and what the session did about it), the account is out of credit, the API key was not accepted.
 * Same rule shape as core-text-mail.ts: the known English shape is matched, the limit / status / the server's own
 * words are filled back in; unknown text passes through.
 */
import { t as tr } from '../i18n'

type Rule = [RegExp, (m: RegExpMatchArray) => string]
/** the server's own words, with the HTTP status when there was one (the head sentence stays clean) */
const said = (s: string | undefined, status: string | undefined) => (s ? (status ? tr('Server said ({status}): {said}', { status, said: s }) : tr('Server said: {said}', { said: s })) : status ? `HTTP ${status}` : '')
const ADVICE: Record<string, string> = {
  ' Compacted the earlier part of the chat and it still did not fit: the newest message or a tool result is too big. Shorten it or attach less, start a new chat, or pick a model with a longer context.':
    'Compacted the earlier part of the chat and it still did not fit: the newest message or a tool result is too big. Shorten it or attach less, start a new chat, or pick a model with a longer context.',
  ' Could not compact the chat to make room. Start a new chat, shorten the message, or pick a model with a longer context.': 'Could not compact the chat to make room. Start a new chat, shorten the message, or pick a model with a longer context.',
  ' Automatic compaction is off: run /compact, start a new chat, or pick a model with a longer context.': 'Automatic compaction is off: run /compact, start a new chat, or pick a model with a longer context.',
}
/** the session's advice at the end of a context-overflow line → its own sentence, and what is left (the server's words) */
function splitAdvice(rest: string): [string, string] {
  for (const [en, key] of Object.entries(ADVICE)) if (rest.endsWith(en)) return [rest.slice(0, -en.length), tr(key)]
  return [rest, '']
}

/** core engine/slow-chat.ts: the advice after a long chat's timeouts when automatic compaction is off */
const SLOW_OFF = 'This chat is long, which can keep the model from answering in time, and automatic compaction is off: run /compact or start a new chat.'

export const MODEL_ERROR_LINES: Rule[] = [
  // a model call that sent nothing in time (core resilience.ts StreamTimeoutError), as the step's last word
  [
    /^(?:No response from the model after (\d+)s|The model stream went quiet for (\d+)s)(?: \((?:gave up after (\d+) retr(?:y|ies)|(retry budget used up))\))?(?:\. (This chat is long, which can keep the model from answering in time, and automatic compaction is off: run \/compact or start a new chat\.))?$/,
    (m) =>
      (m[1] ? tr('No response from the model after {s}s', { s: m[1] }) : tr('The model stream went quiet for {s}s', { s: m[2]! })) +
      (m[3] ? tr(' (gave up after {n} retries)', { n: m[3] }) : m[4] ? tr(' (retry budget used up)') : '') +
      (m[5] ? `。${tr(SLOW_OFF)}` : ''),
  ],
  [
    /^This chat is longer than the model can read at once(?: \(its limit is ([\d,]+) tokens\))?(?: \((\d{3})\))?\.(?: Server said: )?([\s\S]*)$/,
    (m) => {
      const [server, advice] = splitAdvice(m[3] ?? '')
      const head = m[1] ? tr('This chat is longer than the model can read at once (its limit is {n} tokens).', { n: m[1] }) : tr('This chat is longer than the model can read at once.')
      return head + advice + said(server.trim(), m[2])
    },
  ],
  [
    /^The model account has run out of credit or quota(?: \((\d{3})\))?\. Top it up with the provider, or pick another model\.(?: Server said: ([\s\S]*))?$/,
    (m) => tr('The model account has run out of credit or quota. Top it up with the provider, or pick another model.') + said(m[2], m[1]),
  ],
  [
    /^The model service did not accept the API key(?: \((\d{3})\))?: it may be wrong, expired or for another service\. Check the key of this connection in Connections\.(?: Server said: ([\s\S]*))?$/,
    (m) => tr('The model service did not accept the API key: it may be wrong, expired or for another service. Check the key of this connection in Connections.') + said(m[2], m[1]),
  ],
]
