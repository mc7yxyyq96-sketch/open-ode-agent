import type { PluginSummary } from '@ode/server'
import { t, tn } from '../i18n'

/** BL-080c: what the Hooks section of a plugin page says and offers. (BL-107b(3d): copy reads in the UI language) */
export type HookTrustAction = 'trust' | 'untrust'
export interface HooksView {
  tone: 'ok' | 'warn' | 'off'
  label: string
  text: string
  action?: HookTrustAction
  actionLabel?: string
}

type HookPlugin = Pick<PluginSummary, 'name' | 'hooks' | 'hookCommands' | 'status'>

export function hooksView(p: HookPlugin): HooksView | undefined {
  const k = p.hookCommands.length
  if (p.hooks === 'none' || !k) return undefined
  const broken = p.status === 'modified' || p.status === 'missing' || p.status === 'invalid'
  if (p.hooks === 'trusted')
    return {
      tone: 'ok',
      label: t('Trusted'),
      text: tn(k, "Its hook runs in your sessions, in the workspace folder, with your permissions. Trust ends if the plugin's files change.", "Its {n} hooks run in your sessions, in the workspace folder, with your permissions. Trust ends if the plugin's files change."),
      action: 'untrust',
      actionLabel: t('Stop running hooks'),
    }
  if (p.hooks === 'changed')
    return {
      tone: 'warn',
      label: t('Paused'),
      text: tn(k, 'The plugin changed since you trusted its hook, so it is paused. Review the commands below, then trust them again.', 'The plugin changed since you trusted its {n} hooks, so they are paused. Review the commands below, then trust them again.'),
      ...(broken ? {} : { action: 'trust' as const, actionLabel: t('Review and trust…') }),
    }
  return {
    tone: 'off',
    label: t('Not trusted'),
    text: tn(k, 'Its hook does not run until you trust it. Review the commands below first.', 'Its {n} hooks do not run until you trust them. Review the commands below first.'),
    ...(broken ? {} : { action: 'trust' as const, actionLabel: t('Review and trust…') }),
  }
}

/** one row per command; events this agent doesn't run are flagged instead of hidden */
export function hookRows(cmds: PluginSummary['hookCommands']) {
  return cmds.map((h) => ({ event: h.event, matcher: h.matcher && h.matcher !== '*' ? h.matcher : t('any tool'), command: h.command, runs: h.supported !== false, ...(h.supported === false ? { note: t('not run by this app') } : {}) }))
}

/** confirmation copy for the trust dialog */
export function trustPrompt(p: HookPlugin): { title: string; body: string; confirm: string } {
  const runnable = p.hookCommands.filter((h) => h.supported !== false).length
  return {
    title: t("Run {name}'s hooks?", { name: p.name }),
    body: tn(
      runnable,
      "This command runs on matching events in every session, in your workspace, with your permissions. A hook can block tool calls or add to the conversation. If the plugin's files change, the hooks pause until you trust them again.",
      "These {n} commands run on matching events in every session, in your workspace, with your permissions. A hook can block tool calls or add to the conversation. If the plugin's files change, the hooks pause until you trust them again.",
    ),
    confirm: t('Trust and run'),
  }
}

/** toast after a change */
export function trustNote(name: string, trusted: boolean) {
  return trusted ? t('{name} hooks trusted. They run from the next turn.', { name }) : t('{name} hooks stopped. They no longer run.', { name })
}

/** the installer's opt-in line; undefined when the plugin ships no hooks */
export function installTrustLabel(cmds: Array<{ supported?: boolean }>) {
  if (!cmds.length) return undefined
  return tn(cmds.length, 'Also trust and run its hook (you can do this later)', 'Also trust and run its {n} hooks (you can do this later)')
}
