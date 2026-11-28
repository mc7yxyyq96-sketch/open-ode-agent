// BL-MODE-6: new chats start with the saved model pick, else the provider's coding model. The home screen shows it.
import { useEffect } from 'react'
import { newChatPick, saveLastPick, type SavedPick } from '../lib/effort-memory'

interface Cfg {
  providers: Parameters<typeof newChatPick>[1]
  defaultProvider?: string
}

export function useNewChatPick(o: { config: Cfg | undefined; home: boolean; pick: SavedPick | undefined; setPick(p: SavedPick | undefined): void }) {
  const { config, home, setPick } = o
  useEffect(() => {
    if (!home || !config) return
    const p = newChatPick(localStorage, config.providers, config.defaultProvider)
    if (p) setPick(p)
  }, [home, config, setPick])
  return {
    /** the pick a new chat starts with */
    pickFor: (): SavedPick | undefined => o.pick ?? (config ? newChatPick(localStorage, config.providers, config.defaultProvider) : undefined),
    /** remember a pick as the last one */
    save: (p: SavedPick) => saveLastPick(localStorage, p),
    /** change the effort of the current pick and remember it */
    setThinking: (thinking: SavedPick['thinking']) => {
      if (!o.pick) return
      o.setPick({ ...o.pick, thinking })
      saveLastPick(localStorage, { provider: o.pick.provider, model: o.pick.model, thinking })
    },
  }
}
