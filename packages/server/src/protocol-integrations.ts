import type { McpPresetCatalogFields } from './protocol-mcp-catalog'
// MCP catalog presets (BL-342: split out of protocol.ts; types only, re-exported by protocol.ts)

/** BL-098 slice 2: GET /api/mcp/presets — optional built-in MCP servers (one-click, saved in ~/.ode/settings.json) */
export interface McpPresetView extends McpPresetCatalogFields {
  id: string
  server: string
  name: string
  description: string
  package: string
  version: string
  license: string
  homepage: string
  options: Array<{ id: string; label: string; default: boolean }>
  enabled: boolean
  /** the saved entry was edited by hand (switching off only marks it disabled) */
  custom: boolean
  /** current option values */
  values: Record<string, boolean>
}

export interface McpPresetsResponse {
  presets: McpPresetView[]
  /** npx (Node.js) found on PATH — presets start through it */
  npx: boolean
  /** BL-383: uvx (Python uv) found on PATH — the Python presets start through it */
  uvx: boolean
}

/** PUT /api/mcp/presets/:id */
export interface McpPresetBody {
  enabled: boolean
  options?: Record<string, boolean>
}

