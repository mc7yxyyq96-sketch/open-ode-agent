// BL-208: the suite keeps its temp folders inside one per-run folder that is removed when the run ends
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import setup, { createRunDir, removeRunDir, RUN_PREFIX, staleRunDirs } from '../../../test/tmp-run-dir'

describe('per-run test temp folder', () => {
  it('this run (and the processes it spawns) use the run folder as the temp dir', () => {
    const run = process.env.ODE_TEST_RUN_TMP
    expect(run).toBeTruthy()
    expect(path.basename(run!)).toMatch(new RegExp(`^${RUN_PREFIX}`))
    expect(os.tmpdir()).toBe(run)
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-probe-'))
    expect(path.dirname(d)).toBe(run)
    fs.rmSync(d, { recursive: true })
    expect(execFileSync(process.execPath, ['-e', 'process.stdout.write(require("os").tmpdir())']).toString()).toBe(run)
    const mk = execFileSync('sh', ['-c', 'mktemp -d "${TMPDIR:-/tmp}/agent.XXXXXX"']).toString().trim()
    expect(mk.startsWith(run + '/')).toBe(true)
    fs.rmSync(mk, { recursive: true, force: true })
  })

  it('this run has an empty agent home of its own, so a CLI started without one never works in the real ~/.ode', () => {
    const run = process.env.ODE_TEST_RUN_TMP!
    expect(process.env.ODE_HOME).toBe(path.join(run, 'agent-home'))
    expect(fs.statSync(process.env.ODE_HOME!).isDirectory()).toBe(true)
    // what a spawned process sees, as the CLI reads it
    expect(execFileSync(process.execPath, ['-e', 'process.stdout.write(process.env.ODE_HOME || require("os").homedir())']).toString()).toBe(path.join(run, 'agent-home'))
    expect(process.env.ODE_HOME!.startsWith(os.homedir() + path.sep + '.ode')).toBe(false)
  })

  describe('create / sweep / remove', () => {
    let base: string
    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-runbase-'))
    })
    afterEach(() => fs.rmSync(base, { recursive: true, force: true }))

    const fake = (name: string, owner?: object, ageMs = 0) => {
      const d = path.join(base, name)
      fs.mkdirSync(path.join(d, 'agent-x-123', 'deep'), { recursive: true })
      fs.writeFileSync(path.join(d, 'agent-x-123', 'deep', 'f.txt'), 'x')
      if (owner) fs.writeFileSync(path.join(d, '.owner.json'), JSON.stringify(owner))
      if (ageMs) {
        const t = (Date.now() - ageMs) / 1000
        fs.utimesSync(d, t, t)
      }
      return d
    }

    it('sweeps folders of runs that are gone, keeps live ones and anything not ours', () => {
      const dead = fake(`${RUN_PREFIX}dead`, { pid: 999_999_99, startedAt: '' })
      const live = fake(`${RUN_PREFIX}live`, { pid: process.pid, startedAt: '' })
      const oldNoOwner = fake(`${RUN_PREFIX}old`, undefined, 60 * 60_000)
      const newNoOwner = fake(`${RUN_PREFIX}new`)
      const other = fake('agent-someone-else', { pid: 999_999_99 }, 60 * 60_000)
      fs.writeFileSync(path.join(base, `${RUN_PREFIX}file`), 'not a folder')
      fs.symlinkSync(other, path.join(base, `${RUN_PREFIX}link`))
      expect(staleRunDirs(base).sort()).toEqual([dead, oldNoOwner].sort())
      const { dir, swept } = createRunDir(base)
      expect(swept.sort()).toEqual([dead, oldNoOwner].sort())
      for (const d of [live, newNoOwner, other, dir]) expect(fs.existsSync(d)).toBe(true)
      for (const d of [dead, oldNoOwner]) expect(fs.existsSync(d)).toBe(false)
      expect(fs.existsSync(path.join(base, `${RUN_PREFIX}file`))).toBe(true)
      expect(JSON.parse(fs.readFileSync(path.join(dir, '.owner.json'), 'utf8')).pid).toBe(process.pid)
      // the new folder is not stale while this process lives
      expect(staleRunDirs(base)).not.toContain(dir)
      expect(staleRunDirs(base, { alive: () => false })).toContain(dir)
    })

    it('removes only its own folders, read-only leftovers included', () => {
      const { dir } = createRunDir(base)
      const ro = path.join(dir, 'agent-ro-1')
      fs.mkdirSync(path.join(ro, 'sub'), { recursive: true })
      fs.writeFileSync(path.join(ro, 'sub', 'f'), 'x')
      fs.chmodSync(path.join(ro, 'sub'), 0o500)
      fs.chmodSync(ro, 0o500)
      expect(removeRunDir(dir)).toBe(true)
      expect(fs.existsSync(dir)).toBe(false)
      const notOurs = fake('agent-keep')
      expect(removeRunDir(notOurs)).toBe(false)
      expect(fs.existsSync(notOurs)).toBe(true)
    })

    it('globalSetup sets TMPDIR for the run and the teardown restores it and removes the folder', () => {
      const prevTmp = process.env.TMPDIR
      const prevRun = process.env.ODE_TEST_RUN_TMP
      const prevHome = process.env.ODE_HOME
      process.env.TMPDIR = base
      process.env.ODE_HOME = '/somewhere/the/developer/set'
      try {
        const teardown = setup()
        const dir = process.env.TMPDIR!
        expect(path.dirname(dir)).toBe(base)
        expect(path.basename(dir).startsWith(RUN_PREFIX)).toBe(true)
        // the run's own agent home wins over one from the shell, and the shell's comes back afterwards
        expect(process.env.ODE_HOME).toBe(path.join(dir, 'agent-home'))
        fs.mkdirSync(path.join(dir, 'agent-leak-1', 'a'), { recursive: true })
        teardown()
        expect(process.env.TMPDIR).toBe(base)
        expect(process.env.ODE_HOME).toBe('/somewhere/the/developer/set')
        expect(fs.existsSync(dir)).toBe(false)
      } finally {
        process.env.TMPDIR = prevTmp
        process.env.ODE_TEST_RUN_TMP = prevRun
        if (prevHome === undefined) delete process.env.ODE_HOME
        else process.env.ODE_HOME = prevHome
      }
    })
  })
})
