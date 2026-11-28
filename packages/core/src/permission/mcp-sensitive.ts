/** BL-098: actions of browser-driving MCP servers (e.g. Playwright MCP) that must always be confirmed: paying, sending, signing in, account changes, deleting. */
export type SensitiveCategory = 'payment' | 'send' | 'login' | 'account' | 'delete'

export interface SensitiveAction {
  category: SensitiveCategory
  /** one short line for the prompt, e.g. 'clicks button "Pay $42.00" on shop.example.com' */
  reason: string
  /** host of the page the action happens on */
  site?: string
}


const W = (s: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${s})(?=$|[^\\p{L}\\p{N}])`, 'iu')

/** words in a button/link name, strongest first */
const WORDS: Array<[SensitiveCategory, RegExp]> = [
  ['account', W('delete (?:my |your |the )?account|close (?:my |your |the )?account|deactivate(?: account)?|change (?:my |your |the )?password|reset (?:my |your |the )?password|remove (?:my |your |the )?account')],
  ['account', /注销|删除账[号户]|关闭账[号户]|修改密码|重置密码|更改密码/u],
  ['payment', W('pay(?: now)?|pay \\S+|buy(?: now| it now)?|purchase|place (?:my |your |the )?order|complete (?:my |your |the )?(?:order|purchase|payment)|confirm (?:my |your |the )?(?:order|purchase|payment)|submit (?:my |your |the )?(?:order|payment)|order now|subscribe|donate|top up|add funds|send money|transfer(?: money| funds)?|start (?:my |your )?(?:subscription|trial)')],
  ['payment', /支付|付款|立即购买|购买|下单|提交订单|确认订单|确认支付|充值|转账|打赏|订阅|开通会员/u],
  ['send', W('send|post|publish|tweet|retweet|repost|reply|comment|invite|submit (?:application|review|feedback|comment|post)')],
  ['send', /发送|发布|发表|回复|评论|转发|提交/u],
  ['login', W('sign in|sign-in|signin|log in|log-in|login|sign up|sign-up|signup|register|create (?:an |my )?account|authorize|allow access|continue with (?:google|apple|github|microsoft|facebook)')],
  ['login', /登录|登入|登陆|注册|授权/u],
  ['delete', W('delete|remove permanently|permanently delete|erase|empty trash|destroy')],
  ['delete', /删除|永久删除|清空/u],
]

/** what the words say about a button/link name (undefined: nothing sensitive) */
export function sensitiveWords(name: string): SensitiveCategory | undefined {
  const n = name.replace(/\s+/g, ' ').trim()
  if (!n) return undefined
  for (const [cat, re] of WORDS) if (re.test(n)) return cat
  return undefined
}

const CARD_FIELD = /(^|[^a-z])(cc|card|cvc|cvv|csc)([^a-z]|$)|cardnumber|card-number|card_number|creditcard|securitycode/i

const q = (s: string) => JSON.stringify(s.length > 60 ? `${s.slice(0, 59)}…` : s)

/** a browser MCP call (`…__browser_click` and friends) that pays, sends, signs in, changes an account or deletes */
export function classifyMcpBrowserCall(tool: string, input: unknown): SensitiveAction | undefined {
  const m = /(?:^|__)browser_(click|type|press_key|fill_form|select_option)$/.exec(tool)
  if (!m || !input || typeof input !== 'object') return undefined
  const i = input as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  if (m[1] === 'select_option') return undefined
  if (m[1] === 'fill_form') {
    const fields = Array.isArray(i.fields) ? (i.fields as Array<Record<string, unknown>>) : []
    for (const f of fields) {
      const name = str(f.name)
      const s = /password|passcode|one-time|otp/i.test(name) || str(f.type) === 'password' ? 'login' : CARD_FIELD.test(name) || /card number|security code|expiry/i.test(name) ? 'payment' : undefined
      if (s) return { category: s, reason: s === 'payment' ? `fills card details (${q(name)})` : `fills a password (${q(name)})` }
    }
    return undefined
  }
  const el = str(i.element)
  if (m[1] === 'type') {
    if (/password|passcode|one-time code|otp/i.test(el)) return { category: 'login', reason: `types a password into ${q(el)}` }
    if (CARD_FIELD.test(el) || /card number|security code/i.test(el)) return { category: 'payment', reason: `types card details into ${q(el)}` }
    if (i.submit === true) {
      const c = sensitiveWords(el)
      if (c) return { category: c, reason: `submits ${q(el)}` }
    }
    return undefined
  }
  if (m[1] === 'press_key' && str(i.key).toLowerCase() !== 'enter') return undefined
  const c = sensitiveWords(el)
  return c ? { category: c, reason: `${m[1] === 'click' ? 'clicks' : 'presses Enter on'} ${q(el || 'an element')}` } : undefined
}

export const SENSITIVE_LABEL: Record<SensitiveCategory, string> = {
  payment: 'payment',
  send: 'sends or publishes',
  login: 'sign-in or password',
  account: 'account change',
  delete: 'deletes something',
}
