// BL-207: chat view and connections dialog at the smallest window (900×560).
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { rel, toolArg } from '../src/renderer/src/ui/Tool'

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, p), 'utf8')
const css = read('../src/renderer/src/styles.css')
const tool = read('../src/renderer/src/ui/Tool.tsx')
const cwd = '/home/me/work/kyoto-planner'

describe('BL-207 relative paths', () => {
  it('reads the chat folder itself as "."', () => {
    expect(rel(cwd, cwd)).toBe('.')
    expect(rel(cwd + '/', cwd)).toBe('.')
    expect(rel(cwd, cwd + '/')).toBe('.')
  })
  it('still shortens files inside the folder and leaves others alone', () => {
    expect(rel(cwd + '/src/a.ts', cwd)).toBe('src/a.ts')
    expect(rel(cwd + '/src/a.ts', cwd + '/')).toBe('src/a.ts')
    expect(rel('/etc/hosts', cwd)).toBe('/etc/hosts')
    expect(rel(cwd + '-other/x', cwd)).toBe(cwd + '-other/x')
    expect(rel('/x', undefined)).toBe('/x')
    expect(rel(undefined, cwd)).toBe('')
  })
})

describe('BL-207 Grep row', () => {
  it('drops "in …" when searching the chat folder', () => {
    expect(toolArg('Grep', { pattern: 'peak', path: cwd }, cwd)).toBe('peak')
    expect(toolArg('Grep', { pattern: 'peak' }, cwd)).toBe('peak')
  })
  it('keeps "in …" for a sub-folder or outside path', () => {
    expect(toolArg('Grep', { pattern: 'peak', path: cwd + '/src' }, cwd)).toBe('peak in src')
    expect(toolArg('Grep', { pattern: 'peak', path: '/opt/x' }, cwd)).toBe('peak in /opt/x')
  })
})

describe('BL-207 small-window layout rules', () => {
  it('approval buttons sit in one no-wrap group on every approval row', () => {
    expect(tool.match(/className="approval-acts"/g)?.length).toBe(5) // BL-355b: draft branch
    expect(css).toMatch(/\.approval-acts\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(css).toMatch(/\.approval-acts\s*\{[^}]*margin-left:\s*auto/)
  })
  it('keeps the composer above scrolled code blocks', () => {
    expect(css).toMatch(/\.composer-dock\s*\{[^}]*z-index:\s*4/)
  })
  it('table headers do not break mid-word', () => {
    expect(css).toMatch(/\.md th\s*\{[^}]*white-space:\s*nowrap/)
  })
  it('connections dialog has narrow and short-window rules', () => {
    expect(css).toMatch(/@media \(max-width: 900px\)\s*\{[^@]*\.conn-page \.ext-nav/)
    expect(css).toMatch(/@media \(max-height: 640px\)\s*\{[^@]*\.conn-page/)
    expect(css).toMatch(/\.conn-nav-item \.ellipsis\s*\{[^}]*text-overflow:\s*ellipsis/)
  })
})
