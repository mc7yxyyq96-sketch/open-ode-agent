import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('quickAsk', {
  onState(fn: (s: Record<string, unknown>) => void) {
    const h = (_: Electron.IpcRendererEvent, s: Record<string, unknown>) => fn(s)
    ipcRenderer.on('quick-ask:state', h)
    return () => ipcRenderer.removeListener('quick-ask:state', h)
  },
  send(text: string) {
    ipcRenderer.send('quick-ask:send', text)
  },
  stop() {
    ipcRenderer.send('quick-ask:stop')
  },
  hide() {
    ipcRenderer.send('quick-ask:hide')
  },
  open(sessionId: string | null) {
    ipcRenderer.send('quick-ask:open', sessionId)
  },
  drop(paths: string[]) {
    ipcRenderer.send('quick-ask:drop', paths)
  },
})
