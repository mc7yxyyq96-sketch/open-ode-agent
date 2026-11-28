/**
 * SA-15: risk switches. A behaviour that can do real damage (today: Full access) is an opt-in switch, default OFF.
 * Turning one on takes a warning the user confirmed on the desktop or the terminal; the consent is kept
 * with when and where it was given and which version of the warning text was shown. When the text changes (a new
 * version), the old consent no longer counts and the switch reads as off until the user confirms again.
 *
 * The consent file (`~/.ode/risk-consents.json`, 0600) is written only by the panel routes / `agent risk`; the
 * permission engine refuses any tool call that would write it or turn a switch on (see {@link saRiskToolTouch}).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { appendPermissionAudit, auditLogPath } from '../permission/audit'

export type SaRiskLevel = 'high' | 'medium'
export type SaRiskScope = 'global'
export type SaRiskVia = 'desktop' | 'cli'
export const SA_RISK_VIAS: readonly SaRiskVia[] = ['desktop', 'cli']

export interface SaRiskText {
  title: string
  /** one line: what the switch does */
  summary: string
  /** concrete risks: what happens, who is affected, what can't be undone */
  risks: string[]
  /** the safer way that works without the switch */
  safer: string
  /** how to turn it off again */
  howOff: string
}

export interface SaRiskSwitch {
  id: string
  level: SaRiskLevel
  scope: SaRiskScope
  /** what is used while the switch is off */
  safeDefault: string
  text: { en: SaRiskText; zh: SaRiskText }
}

export const SA_FULL_ACCESS = 'full-access'

export const RISK_SWITCHES: readonly SaRiskSwitch[] = [
  {
    id: SA_FULL_ACCESS,
    level: 'high',
    scope: 'global',
    safeDefault: 'auto',
    text: {
      en: {
        title: 'Full access',
        summary: 'Chats set to Full access never stop to ask you before they act.',
        risks: [
          'The agent edits and deletes files, runs commands, works outside the project and outside the sandbox without asking you first.',
          'A command can change or delete anything your account can reach, install software and send data over the network. Deleted files, sent messages and pushed code cannot be taken back.',
          'It applies to every chat set to Full access on this computer (desktop and terminal alike). Only deny rules you saved still block.',
        ],
        safer: 'Auto works on its own inside the project and still asks before anything outside it or anything risky.',
        howOff: 'Turn it off anytime in Risk switches (the mark in the title bar, or the command palette). Chats set to Full access then work like Auto.',
      },
      zh: {
        title: '完整权限',
        summary: '设为「完整权限」的对话在动手前不再停下来问你。',
        risks: [
          '智能体会直接改写、删除文件，运行命令，并在项目外、沙箱外工作，事先不问你。',
          '一条命令就能改动或删除你这个账户能碰到的任何文件、安装软件、把数据发到网络上。删掉的文件、发出的消息、推送的代码都撤不回来。',
          '本机所有设为「完整权限」的对话都受影响，包括从终端开的对话。只有你保存的「拒绝」规则仍会拦住。',
        ],
        safer: '「自动」模式在项目内自己干活，项目外或有风险的操作仍会先问你。',
        howOff: '随时可以关：在「风险开关」里（标题栏的标记或命令面板）。之后设为「完整权限」的对话按「自动」模式工作。',
      },
    },
  },
]

export function saRiskSwitch(id: string): SaRiskSwitch | undefined {
  return RISK_SWITCHES.find((s) => s.id === id)
}

/** a short hash of the warning text in both languages: any change to what the user reads makes a new version */
export function saRiskTextVersion(s: SaRiskSwitch): string {
  const body = JSON.stringify([s.id, s.level, s.scope, s.text.en, s.text.zh])
  return createHash('sha256').update(body).digest('hex').slice(0, 12)
}

/** one switch's consent state as stored */
export interface SaRiskConsent {
  id: string
  scope: string
  on: boolean
  consentedAt?: string
  consentedVia?: SaRiskVia
  /** the version of the warning text the user confirmed */
  textVersion?: string
  offAt?: string
  offVia?: SaRiskVia
}

export interface SaRiskEvent {
  id: string
  scope: string
  on: boolean
  at: string
  via: SaRiskVia
  textVersion: string
}

interface ConsentFile {
  version: 1
  switches: Record<string, SaRiskConsent>
  history: SaRiskEvent[]
}

export const SA_RISK_HISTORY_MAX = 200

/** `~/.ode/risk-consents.json` */
export function saRiskConsentPath(home: string): string {
  return path.join(home, '.ode', 'risk-consents.json')
}

/** a switch as the panels show it */
export interface SaRiskSwitchView {
  id: string
  level: SaRiskLevel
  scope: SaRiskScope
  safeDefault: string
  text: { en: SaRiskText; zh: SaRiskText }
  textVersion: string
  /** in force now (on, and confirmed for this text version) */
  on: boolean
  /** was turned on, but for an older warning text (or before this framework): needs one more confirm */
  needsReconfirm: boolean
  consentedAt?: string
  consentedVia?: SaRiskVia
  offAt?: string
}

export class SaRiskConsentError extends Error {
  constructor(
    readonly code: 'unknown-switch' | 'stale-text' | 'not-confirmed' | 'bad-client',
    message: string,
  ) {
    super(message)
  }
}

const key = (id: string, scope: string) => `${id}@${scope}`

/**
 * The consent store. Reads are cached by the file's mtime and size, so the permission engine can ask it on every
 * decision. A file that can't be read counts as "everything off" and is never rewritten blindly: it is copied aside
 * (`.broken-<time>`) before the next write.
 */
export class SaRiskConsents {
  readonly file: string
  private cache?: { stamp: string; data: ConsentFile }
  constructor(
    readonly home: string,
    private now: () => number = Date.now,
  ) {
    this.file = saRiskConsentPath(home)
  }

  private read(): { data: ConsentFile; broken: boolean } {
    let st: fs.Stats
    try {
      st = fs.statSync(this.file)
    } catch {
      return { data: { version: 1, switches: {}, history: [] }, broken: false }
    }
    const stamp = `${st.mtimeMs}:${st.size}`
    if (this.cache?.stamp === stamp) return { data: this.cache.data, broken: false }
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!j || typeof j !== 'object' || typeof j.switches !== 'object' || !j.switches) throw new Error('bad shape')
      const data: ConsentFile = { version: 1, switches: j.switches, history: Array.isArray(j.history) ? j.history : [] }
      this.cache = { stamp, data }
      return { data, broken: false }
    } catch {
      return { data: { version: 1, switches: {}, history: [] }, broken: true }
    }
  }

  private write(data: ConsentFile, broken: boolean) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    if (broken) {
      try {
        fs.copyFileSync(this.file, `${this.file}.broken-${this.now()}`)
      } catch {}
    }
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, this.file)
    try {
      fs.chmodSync(this.file, 0o600)
    } catch {}
    this.cache = undefined
  }

  record(id: string, scope = 'global'): SaRiskConsent | undefined {
    return this.read().data.switches[key(id, scope)]
  }

  /** is the switch in force: on, and confirmed for the warning text shown today */
  isOn(id: string, scope = 'global'): boolean {
    const s = saRiskSwitch(id)
    const r = this.record(id, scope)
    return !!(s && r?.on && r.textVersion === saRiskTextVersion(s))
  }

  history(): SaRiskEvent[] {
    return [...this.read().data.history]
  }

  view(id: string, scope = 'global'): SaRiskSwitchView | undefined {
    const s = saRiskSwitch(id)
    if (!s) return undefined
    const r = this.record(id, scope)
    const textVersion = saRiskTextVersion(s)
    const on = !!(r?.on && r.textVersion === textVersion)
    return {
      id: s.id,
      level: s.level,
      scope: s.scope,
      safeDefault: s.safeDefault,
      text: s.text,
      textVersion,
      on,
      needsReconfirm: !!(r?.on && !on),
      ...(r?.consentedAt ? { consentedAt: r.consentedAt } : {}),
      ...(r?.consentedVia ? { consentedVia: r.consentedVia } : {}),
      ...(r?.offAt ? { offAt: r.offAt } : {}),
    }
  }

  list(): SaRiskSwitchView[] {
    return RISK_SWITCHES.map((s) => this.view(s.id)!)
  }

  /**
   * Turn a switch on. The caller passes the text version the user saw and confirmed (`textVersion`) and what they
   * typed (`ack`: the switch's id); anything else is refused, so an old dialog or a script can't consent to new text.
   */
  enable(id: string, o: { via: SaRiskVia; textVersion: string; ack: string; scope?: string }): SaRiskSwitchView {
    const s = saRiskSwitch(id)
    if (!s) throw new SaRiskConsentError('unknown-switch', `no risk switch called ${id}`)
    if (!SA_RISK_VIAS.includes(o.via)) throw new SaRiskConsentError('bad-client', 'a switch can be turned on only from the desktop or the terminal')
    const version = saRiskTextVersion(s)
    if (o.textVersion !== version) throw new SaRiskConsentError('stale-text', 'the warning changed since it was shown; read it again')
    if (o.ack.trim() !== s.id) throw new SaRiskConsentError('not-confirmed', `type ${s.id} to confirm`)
    return this.change(s, o.scope ?? 'global', true, o.via, version)
  }

  /** turning off needs no confirm and always works */
  disable(id: string, o: { via: SaRiskVia; scope?: string }): SaRiskSwitchView {
    const s = saRiskSwitch(id)
    if (!s) throw new SaRiskConsentError('unknown-switch', `no risk switch called ${id}`)
    return this.change(s, o.scope ?? 'global', false, SA_RISK_VIAS.includes(o.via) ? o.via : 'desktop', saRiskTextVersion(s))
  }

  private change(s: SaRiskSwitch, scope: string, on: boolean, via: SaRiskVia, textVersion: string): SaRiskSwitchView {
    const { data, broken } = this.read()
    const at = new Date(this.now()).toISOString()
    const k = key(s.id, scope)
    const prev = data.switches[k]
    const rec: SaRiskConsent = on
      ? { id: s.id, scope, on: true, consentedAt: at, consentedVia: via, textVersion }
      : { ...(prev ?? { id: s.id, scope }), on: false, offAt: at, offVia: via }
    const history = [...data.history, { id: s.id, scope, on, at, via, textVersion }].slice(-SA_RISK_HISTORY_MAX)
    this.write({ version: 1, switches: { ...data.switches, [k]: rec }, history }, broken)
    appendPermissionAudit(
      { file: auditLogPath(this.home) },
      {
        at,
        sessionId: 'risk-switches',
        toolCallId: `${s.id}-${this.now()}`,
        tool: 'RiskSwitch',
        kind: 'edit',
        subject: `${s.id} ${on ? 'on' : 'off'} (${via})`,
        outcome: 'allowed',
        by: 'user',
        reason: on ? `risk switch turned on after the warning (text ${textVersion}) was confirmed` : 'risk switch turned off',
        mode: '-',
        safety: true,
      },
    )
    return this.view(s.id, scope)!
  }
}

const RISK_CMD = /risk-consents|\/api\/risk-switches\/[^/\s'"]+\/enable/i

/**
 * SA-16: a tool call (from a model, a bot, or a channel message it acts on) may never turn a risk switch on: writing the
 * consent file, calling the enable route, or running `agent risk on` is refused in every mode, Full access included.
 */
export function saRiskToolTouch(s: { kind: string; paths?: string[]; command?: string }): string | undefined {
  if (s.kind === 'read') return undefined
  if (s.paths?.some((p) => path.basename(p).startsWith('risk-consents.json'))) return 'risk switches can only be changed by you, in the app'
  if (s.command !== undefined && RISK_CMD.test(s.command)) return 'risk switches can only be changed by you, in the app'
  return undefined
}
