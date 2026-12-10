// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

// Roles are Admin and User, grant levels are view and edit (stage 5b, migration 014). The old names may live on in
// migration files (db/), docs and the 014 migration test only. This scan keeps them out of app code and tests.
// Allowed here: tests/legacy-roles.ts, the one file that lists what a stale LEGACY app_users.role column may still hold,
// so the "a login with an old legacy value still signs in" tests can name them (audit.test.ts, session-version.test.ts).

const WEB = resolve(__dirname, '..')
const ROOTS = [WEB, resolve(WEB, '../../packages')]
const SKIP_DIRS = new Set(['node_modules', '.next', 'coverage', 'test-results', 'playwright-report', '.turbo', 'dist'])
const ALLOWED = new Set(['tests/legacy-roles.ts', 'tests/no-legacy-roles.test.ts'])
const EXT = /\.(ts|tsx|mts|mjs|js|json|css)$/

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) yield* walk(full)
    else if (EXT.test(name)) yield full
  }
}

// A quoted string that IS an old role name, or the retired grant level used as an access value (built from parts so this
// file does not match itself).
const [BUILDER, VIEWER, MANAGE] = ['build' + 'er', 'view' + 'er', 'man' + 'age']
const OLD = [BUILDER, VIEWER, MANAGE]
const ROLE_STRING = new RegExp(`(['"\`])(${BUILDER}|${VIEWER})\\1`)
const LEVEL_STRING = new RegExp(`\\baccess\\b[^\\n]*(['"\`])${MANAGE}\\1|(['"\`])${MANAGE}\\2\\s+as\\b`)

describe('no builder / viewer role and no "manage" grant level in app code or tests', () => {
  it('scans the web app and packages', () => {
    const hits: string[] = []
    let scanned = 0
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        const rel = relative(root === WEB ? WEB : resolve(WEB, '../..'), file).split(sep).join('/')
        if (ALLOWED.has(rel)) continue
        scanned++
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          if (ROLE_STRING.test(line) || LEVEL_STRING.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`)
        })
      }
    }
    expect(scanned).toBeGreaterThan(100) // the walk really found the sources
    expect(hits).toEqual([])
  })
  it('the capability map, role list, grant schema and schemas know exactly two roles and two levels', async () => {
    const { ROLES } = await import('@omnimetrics/types')
    expect([...ROLES]).toEqual(['admin', 'user'])
    const { GrantRowSchema } = await import('@/lib/portal/mock/grants')
    const row = { principal: 'x', kind: 'user', via: 'Direct grant' }
    expect(GrantRowSchema.safeParse({ ...row, access: 'view' }).success).toBe(true)
    expect(GrantRowSchema.safeParse({ ...row, access: 'edit' }).success).toBe(true)
    expect(GrantRowSchema.safeParse({ ...row, access: OLD[2] }).success).toBe(false)
    const { ROLE_IDS } = await import('@/lib/datasets/model')
    expect([...ROLE_IDS]).toEqual(['admin', 'user'])
    const { AddUserSchema } = await import('@/lib/admin/types')
    for (const role of ['admin', 'user']) expect(AddUserSchema.safeParse({ op: 'add', username: 'abc.def', email: 'a@b.test', role }).success, role).toBe(true)
    for (const role of OLD.slice(0, 2)) expect(AddUserSchema.safeParse({ op: 'add', username: 'abc.def', email: 'a@b.test', role }).success, role).toBe(false)
  })
})
