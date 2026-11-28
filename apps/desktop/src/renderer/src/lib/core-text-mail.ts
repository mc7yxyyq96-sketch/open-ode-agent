/**
 * The e-mail server errors in plain words (core connectors/mail-errors.ts) in the UI language: a refused sign-in
 * (wrong app password), a server name that is not found, a refused connection, an SSL setting that does not match
 * the port, a server that did not answer or cut the connection, a missing folder, a refused recipient, throttling.
 * Same rule shape as core-text-fs.ts (match the known English shape, re-fill host / folder / the server's words);
 * unknown text passes through. Used for the Email tools' rows, the connector's Test, a draft that did not go out,
 * and the e-mail channel's Test and last problem.
 */
import { getLocale, t as tr } from '../i18n'

type Rule = [RegExp, (m: RegExpMatchArray) => string]
const said = (s: string | undefined) => (s ? tr('Server said: {said}', { said: s }) : '')
const P = '(IMAP|SMTP)'

export const MAIL_ERROR_LINES: Rule[] = [
  [
    new RegExp(`^${P} sign-in refused by (.+?): the address or app password is wrong\\. Many providers \\(QQ, 163, Gmail, Outlook\\) need an app password, not the web login password, and IMAP/SMTP switched on in the mailbox's web settings\\.(?: Server said: (.*))?$`),
    (m) => tr('{proto} sign-in refused by {host}: the address or app password is wrong. Most providers need an app password, and IMAP/SMTP switched on in the web settings.', { proto: m[1]!, host: m[2]! }) + said(m[3]),
  ],
  [/^(.+?) is limiting requests right now: try again in a few minutes\.$/, (m) => tr('{host} is limiting requests right now: try again in a few minutes.', { host: m[1]! })],
  [/^(.+?) refused the recipients(?: (.+?))?: check the addresses\.(?: Server said: (.*))?$/, (m) => tr('{host} refused the recipients {who}: check the addresses.', { host: m[1]!, who: m[2] ?? '' }).replace(/\s+：/, '：') + said(m[3])],
  [new RegExp(`^Email server (.+?) not found: check the ${P} server name, and that this computer is online\\.$`), (m) => tr('Email server {host} not found: check the {proto} server name, and that this computer is online.', { host: m[1]!, proto: m[2]! })],
  [
    new RegExp(`^Email server (.+?) refused the connection: check the ${P} port \\((\\d+) with SSL, (\\d+) without\\) and the SSL setting\\.$`),
    (m) => tr('Email server {host} refused the connection: check the {proto} port ({ssl} with SSL, {plain} without) and the SSL setting.', { host: m[1]!, proto: m[2]!, ssl: m[3]!, plain: m[4]! }),
  ],
  [
    /^Secure connection to (.+?) failed: the SSL setting may not match the port \((\d+) uses SSL\), or the server's certificate is not trusted\.$/,
    (m) => tr("Secure connection to {host} failed: the SSL setting may not match the port ({port} uses SSL), or the server's certificate is not trusted.", { host: m[1]!, port: m[2]! }),
  ],
  [
    new RegExp(`^Email server (.+?) did not answer in time: check the ${P} port and SSL setting, the network, a proxy or firewall, then try again\\.$`),
    (m) => tr('Email server {host} did not answer in time: check the {proto} port and SSL setting, the network, a proxy or firewall, then try again.', { host: m[1]!, proto: m[2]! }),
  ],
  [
    /^Email server (.+?) closed the connection: often the SSL setting does not match the port, or the network dropped\. Try again\.$/,
    (m) => tr('Email server {host} closed the connection: often the SSL setting does not match the port, or the network dropped. Try again.', { host: m[1]! }),
  ],
  [
    /^Mailbox folder "(.+)" not found on (.+?): check the folder name \(INBOX is the inbox; other names depend on the provider\)\.$/,
    (m) => tr('Mailbox folder "{folder}" not found on {host}: check the folder name (INBOX is the inbox; other names depend on the provider).', { folder: m[1]!, host: m[2]! }),
  ],
  [
    /^Email server (.+?) stopped answering after the whole message was handed over, so it may already have been sent\. Check with the recipient \(or the Sent folder\) before sending it again, or they may get it twice\.$/,
    (m) => tr('Email server {host} stopped answering after the whole message was handed over, so it may already have been sent. Check with the recipient (or the Sent folder) before sending it again, or they may get it twice.', { host: m[1]! }),
  ],
  [/^(.+?) refused the request\.(?: Server said: (.*)| It gave no reason\.)$/, (m) => tr('{host} refused the request.', { host: m[1]! }) + (m[2] ? said(m[2]) : tr('It gave no reason.'))],
]

/** one e-mail error line (optionally after the channel's "mailbox: ") in the UI language; anything else as is */
export function localizeMailError(text: string | undefined): string {
  if (!text || getLocale() !== 'zh-CN') return text ?? ''
  const pre = /^mailbox: /.exec(text)?.[0] ?? ''
  const body = text.slice(pre.length)
  for (const [re, fill] of MAIL_ERROR_LINES) {
    const m = body.match(re)
    if (m) return (pre ? tr('mailbox: ') : '') + fill(m)
  }
  return text
}
