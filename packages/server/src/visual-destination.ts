import { connectionIdOf, isConnectionProvider, listConnections } from '@ode/core'

/** A saved connection can be edited without rebuilding its live SDK model.
 * Recheck the recipient of this specific approval just before sending images.
 * Keep connection details in process memory, out of the verification receipt. */
export function pinVisualDestination(id: string, home: string): () => boolean {
  if (!id.startsWith('conn:')) return () => true
  const slash = id.indexOf('/')
  const provider = id.slice(0, slash)
  if (slash < 1 || !isConnectionProvider(provider)) return () => false
  const model = id.slice(slash + 1)
  const key = connectionIdOf(provider)
  const read = () => {
    const c = listConnections(home).find(item => item.id === key)
    if (!c?.enabled || !c.baseURL || !c.models.some(item => item.enabled && item.id === model)) return
    return JSON.stringify([c.baseURL, c.protocol, c.preset, c.deploy, c.createdAt])
  }
  const approved = read()
  return () => !!approved && read() === approved
}
