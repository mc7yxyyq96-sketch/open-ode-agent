import { applyPatchTool } from './apply-patch'
import { bashTool } from './bash'
import { editTool } from './edit'
import { globTool } from './glob'
import { grepTool } from './grep'
import { readTool } from './read'
import type { AgentTool } from './types'
import { todoWriteTool } from './todo'
import { writeTool } from './write'
import { createSkillTool } from './skill'
import { askUserTool } from './ask-user'
import { bashOutputTool, killBashTool } from './bash-jobs'
import { repoMapTool } from './repo-map'
import { codeCallsTool, codeImpactTool, codeOutlineTool, codeSymbolTool } from './code-nav'
import { diagnosticsTool, findReferencesTool, renameSymbolTool } from './lsp'
import { moveFileTool } from './lsp-move'
import { goToDefinitionTool, typeInfoTool } from './lsp-nav'
import { symbolsTool } from './lsp-symbols'

export * from './types'
export { registerSkillTool } from '../engine/defer-skill-tools' // DR-c
export * from './ask-user'
export * from './background'
export { listWorkspaceFiles, type WorkspaceFiles } from './files'
export { REPO_MAP_TOOL } from './repo-map'
export { CODE_OUTLINE_TOOL, CODE_SYMBOL_TOOL, CODE_IMPACT_TOOL, CODE_CALLS_TOOL, codeOutlineTool, codeSymbolTool, codeImpactTool, codeCallsTool } from './code-nav'
export { DIAGNOSTICS_TOOL, FIND_REFERENCES_TOOL, RENAME_SYMBOL_TOOL, diagnosticsTool, findReferencesTool, renameSymbolTool, diagnosticsAfterEdit, AUTO_DIAGNOSTICS_LIMITS } from './lsp'
export type { AutoDiagnosticsLevel, DiagnosticsAfterEditOptions } from './lsp'
export { MOVE_FILE_TOOL, MOVE_FILE_LIMITS, moveFileTool, moveTarget } from './lsp-move'
export { GO_TO_DEFINITION_TOOL, TYPE_INFO_TOOL, goToDefinitionTool, typeInfoTool, declarationAt } from './lsp-nav'
export { SYMBOLS_TOOL, SYMBOLS_LIMITS, SYMBOL_KIND_FILTER, symbolsTool, symbolTree, renderSymbolTree, matchRank } from './lsp-symbols'
export { APPLY_PATCH_TOOL, applyPatchTool, applyHunksToText, parsePatch, usesApplyPatchModel, type PatchFileOp, type PatchHunk } from './apply-patch'
export { resolveEditMatch, type EditMatchStrategy, type ResolvedEdit } from './edit-fuzzy'
export { canonicalFileKey, createSessionReadFiles, externalModifyError, markFileRead, markFileWritten, refreshWrittenFiles, resolveWorkspacePath, TrackedReadFiles, wasFileRead } from './read-state'
export { MAX_SPILL_FILES, toolOutputSpillDir, truncateWithSpill } from './output-spill'
export { repoMapTool, bashOutputTool, killBashTool, bashTool, createSkillTool, editTool, globTool, grepTool, readTool, todoWriteTool, writeTool }
export type { TodoItem } from './todo'

/** Registry of tools available to a session. */
export class ToolRegistry {
  private tools = new Map<string, AgentTool>()
  /** SA-39: `allow` = a restricted preset; a tool it does not pass is never registered (so never offered or run) */
  constructor(
    tools: AgentTool[] = [],
    private allow?: (name: string) => boolean,
  ) {
    tools.forEach((t) => this.register(t))
  }
  register(t: AgentTool) {
    if (this.allow && !this.allow(t.name)) return this
    if (this.tools.has(t.name)) throw new Error(`Tool already registered: ${t.name}`)
    this.tools.set(t.name, t)
    return this
  }
  get(name: string) {
    return this.tools.get(name)
  }
  list() {
    return [...this.tools.values()]
  }
}

export const builtinTools = (o: { applyPatch?: boolean } = {}): AgentTool[] => [
  readTool,
  writeTool,
  editTool,
  ...(o.applyPatch ? [applyPatchTool] : []),
  bashTool,
  bashOutputTool,
  killBashTool,
  globTool,
  grepTool,
  repoMapTool,
  codeOutlineTool,
  codeSymbolTool,
  codeImpactTool,
  codeCallsTool,
  diagnosticsTool,
  findReferencesTool,
  goToDefinitionTool,
  typeInfoTool,
  symbolsTool,
  renameSymbolTool,
  moveFileTool,
  todoWriteTool,
  askUserTool,
]
export { peekFile, peekStat, PEEK_LIMITS, type PeekResult, type PeekRefusal, type PeekStat } from './peek'
export { decodeForEdit, editFileWithPoint, EDIT_LIMITS, encodeForSave, openForEdit, saveEdit, type EditableFile, type EditEol, type EditOpen, type EditRefusal, type EditRefused, type EditWithPointResult, type SaveEditInput, type SaveEditResult } from './file-edit' // FE-a
export { searchFiles, splitGlobs, indentWidth, MAX_SEARCH_CONTEXT, type SearchContextLine, type SearchFilesOptions, type SearchFilesResult, type SearchFile, type SearchLine } from './search'
