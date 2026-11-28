import { useCallback, useEffect, useRef, useState, type MutableRefObject, type SetStateAction } from 'react'
import { isAccepted, type Attachment } from './attachments'
import { NO_CHAT, draftOf } from './chat-drafts'
import { useChatDraftStore, type SetChatDraft } from '../ui/use-chat-draft'

export interface DroppedFileChip {
  id: string
  name: string
  bytes: number
  kind: 'pdf' | 'data' | 'doc' | 'code'
  /** Absolute path when dropped/picked in Electron */
  path?: string
  /** Workspace-relative path when inside `cwd` */
  relPath?: string
  /** Inline UTF-8 content fallback when no filesystem path exists or outside `cwd` */
  content?: string
}

export interface SessionDraftEntry {
  draft: string
  attachments: Attachment[]
  files: DroppedFileChip[]
}

interface SessionAttachmentEntry {
  attachments: Attachment[]
  files: DroppedFileChip[]
}

export const HOME_DRAFT_KEY = '__home__'
const MAX_SESSIONS = 40
const MAX_INLINE_TEXT_BYTES = 64_000
const EMPTY_ATTS: Attachment[] = []
const EMPTY_FILES: DroppedFileChip[] = []

const CODE_EXT = /\.(m?[jt]sx?|c[jt]s|py|rs|go|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|vue|svelte|html|css|scss|sql|sh|zsh|bash)$/i
const DATA_EXT = /\.(jsonc?|jsonl|csv|tsv|ya?ml|toml|xml|ini|env\.example)$/i
const DOC_EXT = /\.(md|mdx|txt|rst|log)$/i

export function classifyNonImageFile(file: { name: string; type: string }): DroppedFileChip['kind'] | null {
  const name = file.name || ''
  const type = (file.type || '').toLowerCase()
  if (/\.pdf$/i.test(name) || type === 'application/pdf') return 'pdf'
  if (CODE_EXT.test(name)) return 'code'
  if (DATA_EXT.test(name) || type === 'application/json' || type === 'text/csv') return 'data'
  if (DOC_EXT.test(name) || type.startsWith('text/')) return 'doc'
  return null
}

/** Accept string for `<input type="file">`: images + common docs/data/code files. */
export const COMPOSER_ACCEPT =
  'image/png,image/jpeg,image/gif,image/webp,.pdf,.csv,.tsv,.md,.mdx,.txt,.json,.jsonc,.jsonl,.yaml,.yml,.toml,.xml,.html,.css,.sql,.sh,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.kt,.c,.cpp,.h,.cs,.swift,.rb,.php,.vue,.svelte,.log'

export function partitionComposerFiles<T extends { name: string; type: string; size: number }>(files: T[]): {
  images: T[]
  docs: Array<{ file: T; kind: DroppedFileChip['kind'] }>
  unsupported: T[]
} {
  const images: T[] = []
  const docs: Array<{ file: T; kind: DroppedFileChip['kind'] }> = []
  const unsupported: T[] = []
  for (const f of files) {
    if (isAccepted(f.type)) images.push(f)
    else {
      const k = classifyNonImageFile(f)
      if (k) docs.push({ file: f, kind: k })
      else unsupported.push(f)
    }
  }
  return { images, docs, unsupported }
}

function toRelInsideCwd(filePath: string, cwd?: string): string | undefined {
  if (!cwd) return undefined
  const normFile = filePath.replace(/\\/g, '/')
  const normCwd = cwd.replace(/\\/g, '').replace(/\/+$/, '')
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!root || normCwd === '') return undefined
  if (normFile.startsWith(`${root}/`)) {
    const rel = normFile.slice(root.length + 1)
    return rel && !rel.startsWith('..') ? rel : undefined
  }
  return undefined
}

let fileSeq = 0

export async function readDroppedDocFile(file: File, kind: DroppedFileChip['kind'], cwd?: string): Promise<DroppedFileChip> {
  const rawPath = (file as File & { path?: string }).path
  const path = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : undefined
  const relPath = path ? toRelInsideCwd(path, cwd) : undefined
  let content: string | undefined
  if (kind !== 'pdf' && !relPath && file.size <= MAX_INLINE_TEXT_BYTES * 2 && typeof file.text === 'function') {
    try {
      const txt = await file.text()
      content = txt.length > MAX_INLINE_TEXT_BYTES ? `${txt.slice(0, MAX_INLINE_TEXT_BYTES)}\n…[truncated]` : txt
    } catch {
      content = undefined
    }
  }
  return {
    id: `doc-${++fileSeq}`,
    name: file.name || `file-${fileSeq}`,
    bytes: file.size,
    kind,
    ...(path ? { path } : {}),
    ...(relPath ? { relPath } : {}),
    ...(content !== undefined ? { content } : {}),
  }
}

export function composePromptWithFiles(text: string, files: readonly DroppedFileChip[]): string {
  if (!files.length) return text
  const refs: string[] = []
  const blocks: string[] = []
  for (const f of files) {
    if (f.relPath && !/\s/.test(f.relPath)) {
      refs.push(`@${f.relPath}`)
    } else if (f.path && f.content === undefined) {
      refs.push(`@${f.path}`)
    } else if (f.content !== undefined) {
      const header = f.path ? `${f.name} (${f.path})` : f.name
      blocks.push(`<attached_file name="${header.replace(/"/g, "'")}">\n${f.content}\n</attached_file>`)
    } else {
      refs.push(`[${f.name}]`)
    }
  }
  const head = refs.join(' ')
  const body = [head, text.trim(), ...blocks].filter(Boolean).join('\n\n')
  return body
}

function revokeEntry(e?: SessionAttachmentEntry): void {
  if (!e) return
  for (const a of e.attachments) if (a.url) URL.revokeObjectURL(a.url)
}

const keyFor = (sid: string | undefined): string => sid || HOME_DRAFT_KEY

/**
 * Per-session persistent text draft (`localStorage['agent.chatDrafts']`), image attachments, and non-image file chips.
 * Combines `useChatDraft`'s restart persistence + `viewRef`/`shown` split with per-session `blob:` attachment & file isolation.
 */
export function useSessionDrafts(activeSid: string | undefined, externalViewRef?: MutableRefObject<string | undefined>) {
  const internalViewRef = useRef<string | undefined>(activeSid)
  const prevSidRef = useRef(activeSid)
  if (prevSidRef.current !== activeSid) {
    prevSidRef.current = activeSid
    internalViewRef.current = activeSid
  }
  const viewRef = externalViewRef ?? internalViewRef
  const { draft, draftsRef, setDraft, setShownDraft, flush } = useChatDraftStore(viewRef, activeSid)

  const key = keyFor(activeSid)
  const [store, setStore] = useState<Record<string, SessionAttachmentEntry>>({})
  const storeRef = useRef(store)
  storeRef.current = store
  const orderRef = useRef<string[]>([])

  const touchKey = (k: string, next: Record<string, SessionAttachmentEntry>): Record<string, SessionAttachmentEntry> => {
    const activeTarget = keyFor(viewRef.current)
    const ord = orderRef.current.filter((x) => x !== k && x in next)
    ord.push(k)
    let out = next
    while (ord.length > MAX_SESSIONS) {
      const oldest = ord.shift()!
      if (oldest !== activeTarget && oldest !== key && out[oldest]) {
        revokeEntry(out[oldest])
        const { [oldest]: _dropped, ...rest } = out
        out = rest
      }
    }
    orderRef.current = ord
    return out
  }

  const updateKey = useCallback((k: string, fn: (cur: SessionAttachmentEntry) => SessionAttachmentEntry) => {
    setStore((prev) => {
      const cur = prev[k] ?? { attachments: EMPTY_ATTS, files: EMPTY_FILES }
      const updated = fn(cur)
      if (updated.attachments.length === 0 && updated.files.length === 0) {
        if (!(k in prev)) return prev
        const { [k]: _empty, ...rest } = prev
        orderRef.current = orderRef.current.filter((x) => x !== k)
        return rest
      }
      return touchKey(k, { ...prev, [k]: updated })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Call synchronously when initiating a session switch so subsequent prefill `setDraft` targets the new session. */
  const switchTarget = useCallback(
    (nextSid: string | undefined) => {
      internalViewRef.current = nextSid
      if (externalViewRef) externalViewRef.current = nextSid
    },
    [externalViewRef],
  )

  const setAttachments = useCallback(
    (v: SetStateAction<Attachment[]>, chatId?: string) => {
      const k = keyFor(chatId !== undefined ? chatId : viewRef.current)
      updateKey(k, (cur) => ({ ...cur, attachments: typeof v === 'function' ? v(cur.attachments) : v }))
    },
    [updateKey, viewRef],
  )

  const setFiles = useCallback(
    (v: SetStateAction<DroppedFileChip[]>, chatId?: string) => {
      const k = keyFor(chatId !== undefined ? chatId : viewRef.current)
      updateKey(k, (cur) => ({ ...cur, files: typeof v === 'function' ? v(cur.files) : v }))
    },
    [updateKey, viewRef],
  )

  /** Move any unsent home draft / attachments / files into a newly created session. */
  const migrateHomeDraft = useCallback(
    (newSid: string) => {
      if (!newSid) return
      const homeText = draftOf(draftsRef.current, NO_CHAT)
      if (homeText.trim() && !draftOf(draftsRef.current, newSid).trim()) {
        setDraft(homeText, newSid)
        setDraft('', NO_CHAT)
      }
      const homeEntry = storeRef.current[HOME_DRAFT_KEY]
      if (homeEntry && (homeEntry.attachments.length > 0 || homeEntry.files.length > 0)) {
        setStore((prev) => {
          const h = prev[HOME_DRAFT_KEY]
          if (!h) return prev
          const existing = prev[newSid] ?? { attachments: EMPTY_ATTS, files: EMPTY_FILES }
          const { [HOME_DRAFT_KEY]: _gone, ...rest } = prev
          orderRef.current = orderRef.current.filter((x) => x !== HOME_DRAFT_KEY)
          return touchKey(newSid, {
            ...rest,
            [newSid]: {
              attachments: [...existing.attachments, ...h.attachments],
              files: [...existing.files, ...h.files],
            },
          })
        })
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftsRef, setDraft],
  )

  const dropSession = useCallback(
    (sid: string) => {
      setDraft('', sid)
      flush()
      setStore((prev) => {
        if (!(sid in prev)) return prev
        revokeEntry(prev[sid])
        const copy = { ...prev }
        delete copy[sid]
        orderRef.current = orderRef.current.filter((x) => x !== sid)
        return copy
      })
    },
    [setDraft, flush],
  )

  useEffect(
    () => () => {
      for (const e of Object.values(storeRef.current)) revokeEntry(e)
    },
    [],
  )

  const cur = store[key]
  return {
    draft,
    setDraft: setDraft as SetChatDraft,
    setShownDraft,
    attachments: cur?.attachments ?? EMPTY_ATTS,
    setAttachments,
    files: cur?.files ?? EMPTY_FILES,
    setFiles,
    switchTarget,
    migrateHomeDraft,
    dropSession,
  }
}
