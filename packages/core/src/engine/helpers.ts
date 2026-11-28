import { z } from 'zod'
import { type AgentRole } from '../agents'
import { GOAL_VERDICT_TOOL } from '../goal'
import { PLAN_TOOL } from '../plan/document'
import { HOOK_EVENTS, type HooksConfig } from '../hooks'
import { pluginAgents, pluginHooks, type PluginContents } from '../plugins'
import { type AgentTool } from '../tools'
import { mergeProviderMeta } from '../provider/vendors'
import { slimSchema } from './slim-schema'

/** JSON Schema for a tool's input, without the `$schema` draft marker some OpenAI-compatible APIs reject. */
export function toolJsonSchema(t: AgentTool): any {
  if (t.jsonSchema) return t.jsonSchema
  const { $schema: _drop, ...schema } = z.toJSONSchema(t.inputSchema) as any
  return slimSchema(schema)
}

/** settings hooks first, then trusted plugin hooks (BL-080c) */
export function withPluginHooks(base: HooksConfig, plugins?: PluginContents[]): HooksConfig {
  const add = pluginHooks(plugins ?? [])
  if (!Object.keys(add).length) return base
  const out: HooksConfig = {}
  for (const ev of HOOK_EVENTS) {
    const list = [...(base[ev] ?? []), ...(add[ev] ?? [])]
    if (list.length) out[ev] = list
  }
  return out
}

/** plugin roles join the configured ones; a project/user role with the same name wins */
export function withPluginAgents(roles: AgentRole[], plugins?: PluginContents[]): AgentRole[] {
  const names = new Set(roles.map((r) => r.name))
  return [...roles, ...pluginAgents(plugins ?? []).filter((r) => !names.has(r.name))]
}


export function safeJson(s: string): any {
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

export type ProviderMeta = Record<string, Record<string, any>>
/** BL-072e: the files the edits of one step changed, checked together after the step's last edit */
export interface StepDiagnostics {
  files: string[]
  /** edits that have added their files so far */
  edits: number
  /** index of the step's last edit call */
  last: number
}
export interface ReasoningBlock {
  id: string
  text: string
  meta?: ProviderMeta
}

/** BL-052: collect one reasoning block per stream id (Anthropic sends several, each with its own signature). */
export function noteReasoning(blocks: ReasoningBlock[], id: string, text: string, meta: ProviderMeta | undefined): void {
  let b = blocks.find((x) => x.id === id)
  if (!b) blocks.push((b = { id, text: '' }))
  b.text += text
  b.meta = mergeProviderMeta(b.meta, meta)
}

export const withMeta = (meta: ProviderMeta | undefined) => (meta && Object.keys(meta).length ? { providerOptions: meta } : {})

/**
 * Reasoning parts for the stored assistant message. Without any provider metadata this stays one
 * plain part (as before); signed or redacted blocks are kept one per block, empty-text redacted
 * blocks included, in stream order.
 */
export function storedReasoning(blocks: ReasoningBlock[], all: string): Array<{ type: 'reasoning'; text: string; providerOptions?: ProviderMeta }> {
  if (!blocks.some((b) => b.meta && Object.keys(b.meta).length)) return all ? [{ type: 'reasoning', text: all }] : []
  return blocks.filter((b) => b.text || (b.meta && Object.keys(b.meta).length)).map((b) => ({ type: 'reasoning' as const, text: b.text, ...withMeta(b.meta) }))
}


/** what the model hears when it calls a tool that is not there right now (moved out of tool-runner.ts for BL-270a) */
export function missingToolText(name: string): string {
  if (name === PLAN_TOOL) return 'PresentPlan is only available in plan mode. You are no longer in plan mode: carry on with the work.'
  if (name === GOAL_VERDICT_TOOL) return 'GoalVerdict is only available during a goal acceptance round.'
  return `Unknown tool: ${name}`
}
