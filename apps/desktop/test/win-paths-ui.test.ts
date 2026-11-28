// BL-211: Windows paths in the renderer (C:\Users\me\shop). The server sends paths in the machine's own form, so on
// Windows tool cards, folder names and the sandbox page used to show whole C:\… paths or the wrong last segment.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { baseName, isWindowsPath, pathSep, pathWithin, samePath, splitDirBase, trimSep } from '../src/renderer/src/lib/paths'
import { rel, toolArg } from '../src/renderer/src/ui/Tool'
import { folderName } from '../src/renderer/src/lib/usage'
import { tildePath, workspacePath } from '../src/renderer/src/lib/sandbox'
import { relPath } from '../src/renderer/src/lib/rewind'
import { splitPath as searchSplit } from '../src/renderer/src/lib/search'
import { splitPath as gitSplit } from '../src/renderer/src/lib/git'
import { codeToolOutcome } from '../src/renderer/src/lib/code-tools'

const W = 'C:\\Users\\me\\shop'
const src = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src', p), 'utf8')

describe('BL-211 path helpers', () => {
  it('knows Windows paths', () => {
    expect(isWindowsPath(W)).toBe(true)
    expect(isWindowsPath('c:/x')).toBe(true)
    expect(isWindowsPath('D:')).toBe(true)
    expect(isWindowsPath('\\\\nas\\share\\x')).toBe(true)
    expect(isWindowsPath('/home/me')).toBe(false)
    expect(isWindowsPath('src\\a.ts')).toBe(false)
    expect(pathSep(W)).toBe('\\')
    expect(pathSep('C:/x/y')).toBe('/')
    expect(pathSep('/a/b')).toBe('/')
  })
  it('trims trailing separators but keeps roots', () => {
    expect(trimSep(W + '\\')).toBe(W)
    expect(trimSep('/a/b//')).toBe('/a/b')
    expect(trimSep('/')).toBe('/')
    expect(trimSep('C:\\')).toBe('C:\\')
  })
  it('takes the last segment with either separator', () => {
    expect(baseName(W)).toBe('shop')
    expect(baseName(W + '\\')).toBe('shop')
    expect(baseName('C:/Users/me/shop/')).toBe('shop')
    expect(baseName('/home/me/shop')).toBe('shop')
    expect(baseName('a.ts')).toBe('a.ts')
    expect(baseName('\\\\nas\\share\\proj')).toBe('proj')
  })
  it('splits dir and base with either separator', () => {
    expect(splitDirBase(W + '\\src\\a.ts')).toEqual({ dir: W + '\\src\\', base: 'a.ts' })
    expect(splitDirBase('src/a.ts')).toEqual({ dir: 'src/', base: 'a.ts' })
    expect(splitDirBase('a.ts')).toEqual({ dir: '', base: 'a.ts' })
    expect(splitDirBase('src\\cart/a.ts')).toEqual({ dir: 'src\\cart/', base: 'a.ts' })
  })
  it('finds a path inside a folder (Windows: any case, either separator)', () => {
    expect(pathWithin(W + '\\src\\a.ts', W)).toBe('src\\a.ts')
    expect(pathWithin('c:\\users\\ME\\shop\\src\\a.ts', W)).toBe('src\\a.ts')
    expect(pathWithin('C:/Users/me/shop/src/a.ts', W)).toBe('src/a.ts')
    expect(pathWithin(W + '\\a.ts', W + '\\')).toBe('a.ts')
    expect(pathWithin(W, W + '\\')).toBe('')
    expect(pathWithin(W + '\\', W)).toBe('')
    expect(pathWithin(W + '-api\\a.ts', W)).toBeUndefined()
    expect(pathWithin('D:\\shop\\a.ts', W)).toBeUndefined()
    expect(pathWithin('C:\\a.ts', 'C:\\')).toBe('a.ts')
    // POSIX stays case-sensitive and "/" only
    expect(pathWithin('/home/me/shop/a.ts', '/home/me/shop')).toBe('a.ts')
    expect(pathWithin('/home/me/Shop/a.ts', '/home/me/shop')).toBeUndefined()
    expect(pathWithin('/home/me/shopping', '/home/me/shop')).toBeUndefined()
    expect(pathWithin('/x', '/')).toBe('x')
    expect(pathWithin('', W)).toBeUndefined()
  })
  it('compares folders', () => {
    expect(samePath(W, 'c:/users/me/shop/')).toBe(true)
    expect(samePath('/a/b', '/a/b/')).toBe(true)
    expect(samePath('/a/b', '/a/B')).toBe(false)
    expect(samePath(undefined, W)).toBe(false)
  })
})

describe('BL-211 tool cards in a Windows folder', () => {
  it('shows paths relative to the chat folder', () => {
    expect(rel(W + '\\src\\cart\\total.ts', W)).toBe('src\\cart\\total.ts')
    expect(rel('c:\\users\\me\\shop\\README.md', W)).toBe('README.md')
    expect(rel(W, W)).toBe('.')
    expect(rel(W + '\\', W)).toBe('.')
    expect(rel('C:\\Users\\me\\Documents\\notes.md', W)).toBe('C:\\Users\\me\\Documents\\notes.md')
  })
  it('tool rows use the relative path', () => {
    expect(toolArg('Read', { file_path: W + '\\src\\a.ts' }, W)).toBe('src\\a.ts')
    expect(toolArg('Grep', { pattern: 'total', path: W }, W)).toBe('total')
    expect(toolArg('Grep', { pattern: 'total', path: W + '\\src' }, W)).toBe('total in src')
  })
  it('code lookups name the file, not the whole path', () => {
    const out = `1 declaration of total\n${W}\\src\\cart\\total.ts:3 · export const total`
    expect(codeToolOutcome('CodeSymbol', out)).toBe('total.ts:3')
  })
  it('every renderer file that splits paths for display uses the shared helpers', () => {
    expect(src('ui/Tool.tsx')).not.toMatch(/\.split\('\/'\)\.(?:filter\(Boolean\)\.)?pop\(\)/)
    expect(src('ui/PastChatsPreview.tsx')).not.toMatch(/split\('\/'\)/)
    expect(src('ui/Extensions.tsx')).not.toMatch(/cwd\.split\('\/'\)/)
    expect(src('ui/FilePeek.tsx')).not.toMatch(/target\.path\.lastIndexOf\('\/'\)/)
    expect(src('ui/ExternalAgent.tsx')).not.toMatch(/f\.path\.lastIndexOf\('\/'\)/)
    expect(src('App.tsx')).not.toMatch(/peekTarget\.path\.split\('\/'\)/)
  })
})

describe('BL-211 folder names and short paths on Windows', () => {
  it('folder name is the last segment, home reads as ~', () => {
    expect(folderName(W)).toBe('shop')
    expect(folderName(W + '\\')).toBe('shop')
    expect(folderName('C:\\Users\\me', 'c:\\users\\me')).toBe('~')
    expect(folderName('/home/me/shop', '/home/me')).toBe('shop')
    expect(folderName('/home/me', '/home/me')).toBe('~')
  })
  it('home paths shorten to ~ with the separator they had', () => {
    expect(tildePath('C:\\Users\\me\\.ode\\settings.json', 'C:\\Users\\me')).toBe('~\\.ode\\settings.json')
    expect(tildePath('c:\\users\\me\\.ode\\settings.json', 'C:\\Users\\me\\')).toBe('~\\.ode\\settings.json')
    expect(tildePath('C:\\Users\\me', 'C:\\Users\\me')).toBe('~')
    expect(tildePath('C:\\Users\\meg\\x', 'C:\\Users\\me')).toBe('C:\\Users\\meg\\x')
    expect(tildePath('/home/me/.ode', '/home/me')).toBe('~/.ode')
  })
  it('workspace paths read as .\\… inside a Windows folder', () => {
    expect(workspacePath(W + '\\.ode\\settings.json', W)).toBe('.\\.ode\\settings.json')
    expect(workspacePath('c:/users/me/shop/build', W)).toBe('./build')
    expect(workspacePath(W, W + '\\')).toBe('.')
    expect(workspacePath('C:\\Users\\me\\cache', W, 'C:\\Users\\me')).toBe('~\\cache')
    expect(workspacePath('/w/p/.ode', '/w/p')).toBe('./.ode')
  })
  it('rewind file list shows paths inside the folder relative to it', () => {
    expect(relPath(W + '\\src\\a.ts', W)).toBe('src\\a.ts')
    expect(relPath('c:\\USERS\\me\\shop\\a.ts', W + '\\')).toBe('a.ts')
    expect(relPath('D:\\x.ts', W)).toBe('D:\\x.ts')
    expect(relPath('/w/p/a.ts', '/w/p')).toBe('a.ts')
  })
  it('search and git rows split names with either separator', () => {
    expect(searchSplit('src\\cart\\total.ts')).toEqual({ dir: 'src\\cart\\', base: 'total.ts' })
    expect(gitSplit('src\\cart\\total.ts')).toEqual({ name: 'total.ts', dir: 'src\\cart' })
    expect(gitSplit('total.ts')).toEqual({ name: 'total.ts', dir: '' })
    expect(gitSplit('src/a.ts')).toEqual({ name: 'a.ts', dir: 'src' })
  })
})
