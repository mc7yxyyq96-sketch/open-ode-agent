/**
 * BL-190: what a chat learns from and with — saved memories and learned lessons (experience).
 *
 * Each chat can keep its own switch for both (SessionMeta.memory / .experience); unset follows the user's settings.
 * Lessons only work while memory is on, so a chat with memory off never gets lessons, whatever its lessons switch says.
 * The desktop app, the server and the CLI all read a chat's switches through this one function, so a chat that had
 * memory or lessons turned off in one place stays that way when it is opened in another.
 */
import type { SessionMeta } from './store'

export type ChatSwitchSource = 'chat' | 'setting' | 'run'

export interface ChatLearning {
  /** saved memories + Remember / Recall / PastChats are on for this chat */
  memory: boolean
  /** learned lessons + ProposeExperience are on for this chat (never without memory) */
  experience: boolean
  /** the lessons switch itself (chat, run or setting), before memory is taken into account */
  experienceSwitch: boolean
  /** where the memory switch comes from: this chat, the setting, or this run only (CLI --no-memory, /memory off) */
  memorySource: ChatSwitchSource
  /** where the lessons switch comes from */
  experienceSource: ChatSwitchSource
  /** the chat's own lessons switch says on, but memory is off, so lessons are off too */
  experienceBlockedByMemory: boolean
}

export interface ChatLearningSettings {
  memory?: { enabled?: boolean }
  experience?: { enabled?: boolean }
}

/** per-run overrides (CLI flags); they beat the chat and the settings but are never saved to the chat */
export interface ChatLearningRun {
  memory?: boolean
  experience?: boolean
}

export function chatLearning(meta: Pick<SessionMeta, 'memory' | 'experience'> | undefined, settings: ChatLearningSettings, run: ChatLearningRun = {}): ChatLearning {
  const pick = (r: boolean | undefined, chat: boolean | undefined, setting: boolean | undefined): [boolean, ChatSwitchSource] =>
    typeof r === 'boolean' ? [r, 'run'] : typeof chat === 'boolean' ? [chat, 'chat'] : [setting ?? true, 'setting']
  const [memory, memorySource] = pick(run.memory, meta?.memory, settings.memory?.enabled)
  const [lessons, experienceSource] = pick(run.experience, meta?.experience, settings.experience?.enabled)
  return { memory, experience: memory && lessons, experienceSwitch: lessons, memorySource, experienceSource, experienceBlockedByMemory: lessons && !memory }
}

/**
 * The meta patch for a chat switch change: true / false keep it on / off for this chat, null goes back to the setting.
 * Returns undefined for anything else (bad input).
 */
export function chatSwitchPatch(key: 'memory' | 'experience', value: unknown): Partial<Pick<SessionMeta, 'memory' | 'experience'>> | undefined {
  if (value === null) return { [key]: undefined }
  if (typeof value === 'boolean') return { [key]: value }
  return undefined
}
