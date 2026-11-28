// Skill routes in one place (kept out of app.ts, at its size cap): your library + trash.
import type { Hono } from 'hono'
import type { SkillInfo } from '@ode/core'
import { skillLibraryRoutes } from './skill-library-routes'

export interface SkillRouteOptions {
  skillDirs?: string[]
}

export function skillRoutes(app: Hono, home: string, o: SkillRouteOptions, skillsFor: (cwd: string) => SkillInfo[]) {
  skillLibraryRoutes(app, { home, dirs: o.skillDirs, pluginSkills: (cwd) => skillsFor(cwd).filter((s) => s.plugin) as never })
}
