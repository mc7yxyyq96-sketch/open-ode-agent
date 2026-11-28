// BL-270c: Auto-review for ordinary chats lives in the user's ~/.ode/settings.json only (off when unset).
// A project file must not be able to turn it on.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadSettings } from '../src'

let home: string
let cwd: string
afterEach(() => {
  if (home) fs.rmSync(home, { recursive: true, force: true })
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})
const dirs = () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-set-home-'))
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-set-proj-'))
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
}

describe('BL-270c Auto-review setting (user file only)', () => {
  it('is off when unset, and a project file cannot turn it on', () => {
    dirs()
    expect(loadSettings(cwd, home).autoReview).toBeUndefined()
    fs.writeFileSync(path.join(cwd, 'settings.json'), JSON.stringify({ autoReview: true }))
    fs.mkdirSync(path.join(cwd, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), JSON.stringify({ autoReview: true }))
    expect(loadSettings(cwd, home).autoReview).toBeUndefined()
  })

  it('turns on only from the user file, and turns off again', () => {
    dirs()
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReview: true, provider: 'mock' }))
    expect(loadSettings(cwd, home).autoReview).toBe(true)
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReview: false, provider: 'mock' }))
    expect(loadSettings(cwd, home).autoReview).toBe(false)
    // junk in the user file is ignored (stays unset), a project true still cannot win
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReview: 'yes' }))
    fs.writeFileSync(path.join(cwd, 'settings.json'), JSON.stringify({ autoReview: true }))
    expect(loadSettings(cwd, home).autoReview).toBeUndefined()
  })
})

describe('BL-270e Auto-review model (user file only)', () => {
  it('is unset by default, and a project file cannot pick the reviewer', () => {
    dirs()
    expect(loadSettings(cwd, home).autoReviewModel).toBeUndefined()
    fs.writeFileSync(path.join(cwd, 'settings.json'), JSON.stringify({ autoReviewModel: 'mock/cheap' }))
    fs.mkdirSync(path.join(cwd, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), JSON.stringify({ autoReviewModel: 'mock/cheap' }))
    expect(loadSettings(cwd, home).autoReviewModel).toBeUndefined()
  })

  it('is read only from the user file, cleared when removed, and junk is ignored', () => {
    dirs()
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReview: true, autoReviewModel: 'mock/cheap', provider: 'mock' }))
    expect(loadSettings(cwd, home).autoReviewModel).toBe('mock/cheap')
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReview: true, provider: 'mock' }))
    expect(loadSettings(cwd, home).autoReviewModel).toBeUndefined()
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoReviewModel: 'yes' }))
    fs.mkdirSync(path.join(cwd, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.json'), JSON.stringify({ autoReviewModel: 'mock/cheap' }))
    expect(loadSettings(cwd, home).autoReviewModel).toBeUndefined()
  })
})
