import fs from 'node:fs'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { toolImagesOf } from './images'
import { readSettingsText, writeSettingsJson } from '../settings-text'

/**
 * BL-282: local models (Ollama, LM Studio, any OpenAI-compatible server on this machine or the LAN).
 *
 * A local GPU reads the prompt at a few hundred to a few thousand tokens per second and writes 20–60 tokens per
 * second, and its context is often small (Ollama defaults to 4k–32k depending on VRAM). What is cheap on a cloud
 * API is slow here: a thinking model that "thinks" 3 000 tokens about a chart spends minutes; a 60k-token
 * compaction prompt alone takes a minute or more to read and overflows the context. These switches (all on by
 * default, ~/.ode/settings.json `localModels`) make local models fast without touching cloud models.
 */
export interface LocalModelSettings {
  /** a step that looks at new images (attached or from a tool) runs with thinking off (default true) */
  fastVision?: boolean
  /** compaction on a local model: thinking off, capped output, prompt sized to the context (default true) */
  fastCompaction?: boolean
  /** hide the code-navigation tools (their definitions cost ~3k tokens per call); Grep/Read/Bash stay (default true) */
  leanTools?: boolean
  /** the local server's context length in tokens, used for auto-compaction and the compaction prompt (default 32768) */
  contextWindow?: number
}

export const LOCAL_MODEL_DEFAULTS: Required<LocalModelSettings> = { fastVision: true, fastCompaction: true, leanTools: true, contextWindow: 32_768 }

/** context lengths the settings page offers (tokens) */
export const LOCAL_CONTEXT_CHOICES = [8_192, 16_384, 32_768, 65_536, 131_072, 262_144]

/** code-navigation tools a local model goes without under `leanTools` (Read, Grep, Glob, Bash, Edit… stay) */
export const LEAN_HIDDEN_TOOLS = new Set(['Symbols', 'CodeCalls', 'CodeSymbol', 'GoToDefinition', 'FindReferences', 'RenameSymbol', 'TypeInfo', 'RepoMap', 'CodeImpact', 'CodeOutline'])

/** compaction on a local model: output cap (the summary prompt asks for far less) */
export const LOCAL_COMPACTION_MAX_OUTPUT = 1_536
/** compaction on a local model: transcript token cap */
export const LOCAL_COMPACTION_MAX_TRANSCRIPT_TOKENS = 12_000
/** compaction on a local model: tool call / result text kept per item in the transcript */
export const LOCAL_COMPACTION_CLIP = { call: 400, result: 800 }
/** compaction on a local model: the transcript may use this share of the context (system prompt + summary need the rest) */
export const LOCAL_COMPACTION_SHARE = 0.5

/**
 * Said next to pictures the user attached when the step runs without thinking, so the model still reads a
 * chart carefully (axes, units, legend first) instead of guessing. Sent with the request only, never stored.
 */
export const IMAGE_READING_HINT =
  '(Reading the image: first note what it shows — for a chart the type, axes, units and legend. Read values against the gridlines and say when a value is estimated. Then answer directly.)'

export function cleanLocalModelSettings(v: unknown): LocalModelSettings | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const s = v as Record<string, unknown>
  const out: LocalModelSettings = {}
  for (const k of ['fastVision', 'fastCompaction', 'leanTools'] as const) if (typeof s[k] === 'boolean') out[k] = s[k] as boolean
  const w = s.contextWindow
  if (typeof w === 'number' && Number.isFinite(w) && w >= 2_048 && w <= 10_000_000) out.contextWindow = Math.round(w)
  return Object.keys(out).length ? out : undefined
}

/** the settings with defaults filled in */
export function localModelSettings(s?: LocalModelSettings): Required<LocalModelSettings> {
  return { ...LOCAL_MODEL_DEFAULTS, ...(cleanLocalModelSettings(s) ?? {}) }
}

/** `localModels` as saved in a settings file (undefined when the file has none) */
export function readLocalModelSettings(file: string): LocalModelSettings | undefined {
  try {
    return cleanLocalModelSettings(JSON.parse(readSettingsText(file))?.localModels)
  } catch {
    return undefined
  }
}

/** merge a change into `localModels` of a settings file (null value = back to the default); returns what is saved */
export function setLocalModelSettings(file: string, patch: Record<string, unknown>): LocalModelSettings {
  let s: Record<string, any> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur: Record<string, unknown> = { ...(cleanLocalModelSettings(s.localModels) ?? {}) }
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in LOCAL_MODEL_DEFAULTS)) throw new Error(`unknown setting localModels.${k}`)
    if (v === null) delete cur[k]
    else {
      const one = cleanLocalModelSettings({ [k]: v })
      if (!one) throw new Error(`invalid value for localModels.${k}`)
      cur[k] = (one as Record<string, unknown>)[k]
    }
  }
  const saved = cleanLocalModelSettings(cur) ?? {}
  if (Object.keys(saved).length) s.localModels = saved
  else delete s.localModels
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return saved
}

/** `vision.maxPixels` as saved in a settings file */
export function readVisionMaxPixels(file: string): number | undefined {
  try {
    const v = JSON.parse(readSettingsText(file))?.vision?.maxPixels
    return typeof v === 'number' && v >= 0 ? v : undefined
  } catch {
    return undefined
  }
}

/** set `vision.maxPixels` in a settings file (0 = send images as they are, null = default) */
export function setVisionMaxPixels(file: string, v: number | null): number | undefined {
  if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (v > 0 && v < 65_536) || v > 100_000_000)) throw new Error('maxPixels must be 0 (as is) or between 65536 and 100000000')
  let s: Record<string, any> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const vision = s.vision && typeof s.vision === 'object' && !Array.isArray(s.vision) ? { ...s.vision } : {}
  if (v === null) delete vision.maxPixels
  else vision.maxPixels = Math.round(v)
  if (Object.keys(vision).length) s.vision = vision
  else delete s.vision
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
  return v === null ? undefined : Math.round(v)
}

const isImagePart = (p: any) => p?.type === 'image' || (p?.type === 'file' && typeof p.mediaType === 'string' && p.mediaType.startsWith('image/'))
const hasImages = (m: ModelMessage) =>
  (m.role === 'tool' || m.role === 'user') && Array.isArray(m.content) && (m.content as any[]).some((p) => isImagePart(p) || toolImagesOf(p).length > 0)

/**
 * Images the model has not answered yet: in the messages after its last reply (the user's new message with
 * attachments, or tool results that just returned screenshots). 'user' when the user attached them.
 */
export function freshImages(messages: ModelMessage[]): 'user' | 'tool' | undefined {
  let found: 'user' | 'tool' | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant') break
    if (hasImages(m)) found = m.role === 'user' ? 'user' : (found ?? 'tool')
  }
  return found
}

/** add the image-reading hint to the user's newest message with attachments (request copy only) */
export function withImageHint(messages: ModelMessage[]): ModelMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant') break
    if (m.role === 'user' && Array.isArray(m.content)) {
      const out = messages.slice()
      out[i] = { ...m, content: [...(m.content as any[]), { type: 'text', text: IMAGE_READING_HINT }] } as ModelMessage
      return out
    }
  }
  return messages
}

/**
 * Drop the thinking of assistant turns before the latest user message. Vendors don't read it back (DeepSeek,
 * Qwen and Ollama templates skip it; Claude strips it), and the ones that bill it (some keep earlier thinking)
 * pay for every word again on each call. The current turn's thinking stays: tool-call follow-ups need it
 * (DeepSeek/Kimi reasoning_content, Claude signatures). Gemini signatures live on tool-call parts and stay too.
 * Messages that would end up empty keep their thinking. Same objects when nothing is dropped.
 */
export function dropOldReasoning(messages: ModelMessage[]): ModelMessage[] {
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i]!.role === 'user') {
      lastUser = i
      break
    }
  if (lastUser <= 0) return messages
  let out: ModelMessage[] | undefined
  for (let i = 0; i < lastUser; i++) {
    const m = messages[i]!
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const parts = m.content as any[]
    if (!parts.some((p) => p?.type === 'reasoning')) continue
    const kept = parts.filter((p) => p?.type !== 'reasoning')
    if (!kept.length) continue
    out ??= messages.slice()
    out[i] = { ...m, content: kept } as ModelMessage
  }
  return out ?? messages
}
