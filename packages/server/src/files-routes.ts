import fs from 'node:fs'
import path from 'node:path'
import {
  listWorkspaceFiles,
  peekFile,
  searchFiles,
  MAX_SEARCH_CONTEXT,
  peekStat,
  inspectWorkspace,
  deriveStarters,
  loadSettings,
} from '@ode/core'
import { Hono } from 'hono'
import type {
  FilesResponse,
  FilePeekResponse,
  FileStatResponse,
  SearchFilesResponse,
  WorkspaceResponse,
} from './protocol'

/** Workspace file list / peek / search / profile (split out of app.ts, BL-342). */
export function filesRoutes(app: Hono, d: { home: string }): void {
  const { home } = d

  /** workspace file list for `@` mentions; cached briefly so typing doesn't re-walk the tree */
  const fileCache = new Map<string, { at: number; p: Promise<FilesResponse> }>()
  app.get('/api/files', async (c) => {
    const cwdQ = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = path.resolve(cwdQ)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: `not a directory: ${cwd}` }, 400)
    const hit = fileCache.get(cwd)
    if (hit && Date.now() - hit.at < 5000) return c.json(await hit.p)
    const p = listWorkspaceFiles(cwd).then((r) => ({ cwd, ...r }) satisfies FilesResponse)
    fileCache.set(cwd, { at: Date.now(), p })
    return c.json(await p)
  })

  /** BL-106: one file for the desktop code peek; refusals (secret, deny rule, outside, missing, binary) are 200s with ok:false */
  app.get('/api/file', (c) => {
    const cwdQ = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = path.resolve(cwdQ)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: `not a directory: ${cwd}` }, 400)
    const file = c.req.query('path')
    if (!file) return c.json({ error: 'path is required' }, 400)
    let rules
    try {
      rules = loadSettings(cwd, home).permissions
    } catch {}
    return c.json(peekFile(cwd, file, { rules }) satisfies FilePeekResponse)
  })
  /** BL-106c: size + mtime only (same refusals), polled by the peek to pick up edits made outside the agent */
  app.get('/api/file/stat', (c) => {
    const cwdQ = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = path.resolve(cwdQ)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: `not a directory: ${cwd}` }, 400)
    const file = c.req.query('path')
    if (!file) return c.json({ error: 'path is required' }, 400)
    let rules
    try {
      rules = loadSettings(cwd, home).permissions
    } catch {}
    return c.json(peekStat(cwd, file, { rules }) satisfies FileStatResponse)
  })

  /** BL-106d: "Search in files" (literal by default; secret files and Read deny rules are left out and counted) */
  app.get('/api/search/files', async (c) => {
    const cwdQ = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = path.resolve(cwdQ)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: `not a directory: ${cwd}` }, 400)
    const q = c.req.query('q') ?? ''
    if (q.length > 500) return c.json({ error: 'query is too long' }, 400)
    let rules
    try {
      rules = loadSettings(cwd, home).permissions
    } catch {}
    const flag = (k: string) => c.req.query(k) === '1'
    const ctxQ = c.req.query('ctx')
    const context = ctxQ === undefined ? 0 : Number(ctxQ)
    if (!Number.isInteger(context) || context < 0 || context > MAX_SEARCH_CONTEXT) return c.json({ error: `ctx must be 0..${MAX_SEARCH_CONTEXT}` }, 400)
    // BL-106e: a newer keystroke aborts this request; stop ripgrep with it
    const r = await searchFiles(cwd, { query: q, regex: flag('regex'), caseSensitive: flag('case'), wholeWord: flag('word'), include: c.req.query('include'), exclude: c.req.query('exclude'), context, rules, signal: c.req.raw.signal })
    return c.json({ cwd, ...r } satisfies SearchFilesResponse)
  })

  const workspaceCache = new Map<string, { at: number; p: Promise<WorkspaceResponse> }>()
  app.get('/api/workspace', async (c) => {
    const cwdQ = c.req.query('cwd') ?? ''
    if (!path.isAbsolute(cwdQ)) return c.json({ error: 'cwd must be an absolute path' }, 400)
    const cwd = path.resolve(cwdQ)
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return c.json({ error: `not a directory: ${cwd}` }, 400)
    const hit = workspaceCache.get(cwd)
    if (hit && Date.now() - hit.at < 10_000) return c.json(await hit.p)
    const p = inspectWorkspace(cwd).then((profile) => ({ cwd, profile, starters: deriveStarters(profile) }) satisfies WorkspaceResponse)
    workspaceCache.set(cwd, { at: Date.now(), p })
    return c.json(await p)
  })

}
