/**
 * NS-d 嵌套子代理: how many levels of sub-agents a chat may have.
 *
 * `agents.maxDepth` in the user's ~/.ode/settings.json only (a project file can't raise it). 1 = today (the main chat's
 * sub-agents can't start their own), at most 3. A sub-agent below the limit gets the Task tool; everything below the main
 * chat shares one budget of Task calls per main-chat turn, runs in the foreground, and asks for approval through the main
 * chat like any sub-agent (permission requests bubble up; answers route down). A sub-agent's sub-agents only get tools it
 * has itself (a read-only sub-agent can't start one that edits or runs commands).
 */
import os from 'node:os'
import path from 'node:path'
import { readSettingsText } from '../settings-text'

export const AGENT_DEPTH_DEFAULT = 1
export const AGENT_DEPTH_MAX = 3

/** a whole number 1..3, else undefined (ignored) */
export function cleanMaxAgentDepth(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : Number.NaN
  return Number.isInteger(n) && n >= 1 && n <= AGENT_DEPTH_MAX ? n : undefined
}

/** the user's `agents.maxDepth` (user settings file only), default 1 */
export function userMaxAgentDepth(home: string = os.homedir()): number {
  try {
    const s = JSON.parse(readSettingsText(path.join(home, '.ode', 'settings.json')))
    return cleanMaxAgentDepth(s?.agents?.maxDepth) ?? AGENT_DEPTH_DEFAULT
  } catch {
    return AGENT_DEPTH_DEFAULT
  }
}

/** shared by every session below one main chat: Task calls started by sub-agents in the current main-chat turn */
export interface AgentTree {
  nested: number
  max: number
}

/** the brief line a sub-agent that may delegate gets */
export const nestedPreamble = (depth: number, max: number) =>
  `You may delegate a well-scoped part of your brief with the Task tool (you are sub-agent level ${depth} of ${max}; ` +
  `${depth + 1 < max ? 'your sub-agents may delegate again' : 'your sub-agents cannot delegate further'}). Run them in the foreground; they can only use tools you have yourself; include what they found in your own report.`
