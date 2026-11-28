// The preload bridge (src/preload/index.ts). Every member is optional: the renderer also runs in tests and must
// keep working when a desktop-only part is missing.
type OdeBridge = import('../../preload/index').AgentBridge

interface Window {
  agent: Partial<OdeBridge> & Pick<OdeBridge, 'serverInfo'>
}
