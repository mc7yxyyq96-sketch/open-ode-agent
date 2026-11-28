import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { fileErrorText } from '../../../packages/core/src/tools/fs-errors'
import { localizeToolOutput } from '../src/renderer/src/lib/core-text'

afterEach(() => _resetLocale({ pref: 'en' }))
const err = (code: string) => Object.assign(new Error(code), { code })
const lines = [
  fileErrorText(err('EACCES'), 'src/a.ts', 'read'),
  fileErrorText(err('EACCES'), 'src/a.ts', 'write'),
  fileErrorText(err('EPERM'), 'src/a.ts', 'write'),
  fileErrorText(err('ENOTDIR'), 'a.txt/b', 'write'),
  fileErrorText(err('EISDIR'), 'src', 'write'),
  fileErrorText(err('EBUSY'), 'a.xlsx', 'write'),
  fileErrorText(err('EROFS'), 'a.txt', 'write'),
  fileErrorText(err('ENOSPC'), 'a.txt', 'write'),
  fileErrorText(err('ENOENT'), 'lib', 'list'),
  'notes.txt is a file, not a folder. Use Read to read it.',
]

describe('file tool errors (core fs-errors.ts) in the UI language', () => {
  it('English stays byte-identical', () => {
    for (const l of lines) expect(localizeToolOutput(l, 'Read')).toBe(l)
  })

  it('every shape reads in Chinese with the path kept', () => {
    _resetLocale({ pref: 'zh-CN' })
    const zh = lines.map((l) => localizeToolOutput(l, 'Edit'))
    expect(zh).toEqual([
      '没有权限：无法读取 src/a.ts。本应用没有权限；请检查它的权限和所有者。它不一定是不存在。',
      '没有权限：无法写入 src/a.ts。本应用没有权限；请检查它的权限和所有者，或者它是不是只读的。',
      '没有权限：无法写入 src/a.ts。本应用没有权限，或者另一个程序锁住了它；请检查权限，或关闭那个程序。',
      '无法写入 a.txt/b：路径中有一段是文件，不是文件夹。',
      'src 是文件夹，不是文件。请写到它里面的某个文件路径。',
      'a.xlsx 正被另一个程序占用。请关闭那个程序（或等它结束）后重试。',
      '无法写入 a.txt：磁盘或文件夹是只读的。',
      '无法写入 a.txt：磁盘已满。请腾出空间后重试。',
      '未找到文件夹：lib',
      'notes.txt 是文件，不是文件夹。请用 Read 读取它。',
    ])
  })
})
