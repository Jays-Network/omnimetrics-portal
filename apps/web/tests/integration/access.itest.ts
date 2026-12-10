import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as content from '@/lib/portal/pg/content'
import * as dashboards from '@/lib/portal/pg/dashboards'
import * as datasetsRepo from '@/lib/datasets/pg'
import * as integrations from '@/lib/portal/pg/integrations'
import * as users from '@/lib/portal/pg/users'
import type { OrgCtx } from '@/lib/portal/pg/org'
import { inAppTx, withUser } from '@/lib/portal/pg/tx'
import { getAppDb } from '@/lib/db'
import { connect, startWorld, type World } from './harness'

// pg-only behaviour (the mock has no real grants), and the transaction-local context.

describe('grants', () => {
  let w: World
  let admin: OrgCtx
  let editor: OrgCtx
  let reader: OrgCtx
  let top: string
  let open: string
  let closed: string
  let board: string

  const make = async (kind: 'folder' | 'dashboard', parentId: string | null, name: string) => {
    const r = await content.apply(admin, { op: 'create', kind, parentId, name })
    if (!r.ok) throw new Error(r.error)
    return r.createdId!
  }
  const ids = async (ctx: OrgCtx) => (await content.tree(ctx)).map((n) => n.id)

  beforeEach(async () => {
    w = await startWorld()
    admin = await w.ctx(w.aAdmin)
    editor = await w.ctx(w.aEditor)
    reader = await w.ctx(w.aReader)
    top = await make('folder', null, `T ${randomUUID().slice(0, 8)}`)
    open = await make('folder', top, 'Open')
    closed = await make('folder', top, 'Closed')
    board = await make('dashboard', open, 'Board')
  })
  afterEach(() => w.close())

  it('default deny: without a grant a User sees nothing', async () => {
    expect(await ids(editor)).toEqual([])
    expect(await ids(reader)).toEqual([])
    expect(await dashboards.get(reader, board)).toBeNull()
  })

  it('a folder grant covers its descendants and shows the path to it, but not the siblings', async () => {
    await w.grant(w.orgA.id, w.aEditor.id, open, 'edit')
    expect((await ids(editor)).sort()).toEqual([top, open, board].sort())
    expect((await dashboards.get(editor, board))!.yourAccess).toBe('edit')
    expect((await content.apply(editor, { op: 'create', kind: 'dashboard', parentId: open, name: 'Mine' })).ok).toBe(true)
    expect(await content.apply(editor, { op: 'create', kind: 'dashboard', parentId: top, name: 'No' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await content.apply(editor, { op: 'create', kind: 'dashboard', parentId: closed, name: 'No' })).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('a User with a view grant is view-only, one with an edit grant edits (migration 014 turned a stale edit grant of a view-only member into view)', async () => {
    await w.grant(w.orgA.id, w.aReader.id, open, 'view')
    await w.grant(w.orgA.id, w.aEditor.id, open, 'edit')
    expect((await dashboards.get(reader, board))!.yourAccess).toBe('view')
    expect(await content.apply(reader, { op: 'rename', id: board, name: 'X' })).toMatchObject({ ok: false, code: 'forbidden' })
    await expect(dashboards.versions(reader, board)).rejects.toThrow('forbidden')
    expect((await dashboards.get(editor, board))!.yourAccess).toBe('edit')
    expect(await content.apply(editor, { op: 'rename', id: board, name: 'Renamed' })).toMatchObject({ ok: true })
    expect((await dashboards.saveVersion(editor, board, { restore: 1 }, 'x')).ok).toBe(true)
    // the tree tells the UI which nodes this User may edit (a hint only; the writes above are checked on the server)
    const nodes = await content.tree(editor)
    expect(nodes.filter((n) => n.canEdit).map((n) => n.id).sort()).toEqual([open, board].sort())
    expect((await content.tree(admin)).some((n) => n.canEdit)).toBe(false) // Admins are implicit: no flag
    expect((await content.tree(reader)).some((n) => n.canEdit)).toBe(false)
  })

  it('an edit grant gives edit on that node and below and NOTHING else: no grants, no top-level folders, no users, connections or datasets', async () => {
    await w.grant(w.orgA.id, w.aEditor.id, null, 'edit') // even account-wide
    expect(await content.apply(editor, { op: 'create', kind: 'folder', parentId: null, name: 'Top' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await content.apply(editor, { op: 'rename', id: top, name: 'Zed' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await content.apply(editor, { op: 'delete', id: top })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await dashboards.setGrants(editor, board, [])).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await users.list(editor)).toMatchObject({ ok: false, code: 'not_found' })
    expect(await users.add(editor, { id: w.aEditor.id, username: w.aEditor.username }, { username: 'x.nope', email: 'x.nope@example.test', role: 'admin' })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await integrations.list(editor)).toMatchObject({ ok: false, code: 'not_found' })
    expect(await datasetsRepo.list(editor)).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('the database refuses the retired level "manage"', async () => {
    await expect(w.grant(w.orgA.id, w.aReader.id, open, ['man', 'age'].join('') as never)).rejects.toMatchObject({ code: '23514' })
  })

  it('the nearest grant wins, and a narrower one blocks deleting the folder above it', async () => {
    await w.grant(w.orgA.id, w.aEditor.id, null, 'edit')
    await w.grant(w.orgA.id, w.aEditor.id, board, 'view')
    expect((await dashboards.get(editor, board))!.yourAccess).toBe('view')
    await expect(dashboards.versions(editor, board)).rejects.toThrow('forbidden')
    await expect(dashboards.saveVersion(editor, board, { restore: 1 }, 'b')).rejects.toThrow('forbidden')
    await expect(dashboards.grants(editor, board)).rejects.toThrow('forbidden')
    expect(await content.apply(editor, { op: 'delete', id: open })).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('setGrants replaces direct grants only and refuses edits to inherited rows', async () => {
    await w.grant(w.orgA.id, w.aEditor.id, open, 'edit')
    const shown = (await dashboards.grants(admin, board))!
    expect(shown.map((r) => [r.principal, r.via])).toContainEqual([w.aEditor.username, 'Folder grant'])
    const mine = { principal: w.aReader.username, kind: 'user' as const, access: 'view' as const, via: 'Direct grant' }
    expect(await dashboards.setGrants(admin, board, [...shown, mine])).toMatchObject({ ok: true })
    const changed = shown.map((r) => (r.via === 'Folder grant' ? { ...r, access: 'view' as const } : r))
    expect(await dashboards.setGrants(admin, board, changed)).toMatchObject({ ok: false, code: 'invalid' })
    expect(await dashboards.setGrants(admin, board, [mine, mine])).toMatchObject({ ok: false, code: 'invalid' })
    expect(await dashboards.setGrants(admin, board, [{ ...mine, kind: 'group' }])).toMatchObject({ ok: false, code: 'invalid' })
    expect((await dashboards.get(reader, board))!.yourAccess).toBe('view')
    expect(await dashboards.setGrants(admin, board, [])).toMatchObject({ ok: true })
    expect(await dashboards.get(reader, board)).toBeNull()
  })

  it('records who saved, whatever author label is passed', async () => {
    const r = await dashboards.saveVersion(admin, board, { restore: 1 }, 'someone else')
    expect(r.ok && r.versions.at(-1)!.author).toBe(w.aAdmin.username)
  })

  it('a node under a deleted folder is gone', async () => {
    await content.apply(admin, { op: 'delete', id: open })
    expect(await dashboards.get(admin, board)).toBeNull()
    expect(await dashboards.saveVersion(admin, board, { restore: 1 }, 'x')).toMatchObject({ ok: false, code: 'not_found' })
    expect(await content.apply(admin, { op: 'rename', id: board, name: 'X' })).toMatchObject({ ok: false, code: 'not_found' })
  })
})

describe('context is transaction-local', () => {
  // Real transactions on one pooled connection; reads only, nothing is written.
  const g = globalThis as unknown as { __omniSqlApp?: unknown }
  let sql: Awaited<ReturnType<typeof connect>>

  beforeEach(async () => {
    sql = await connect('TEST_DATABASE_URL_APP')
    g.__omniSqlApp = sql
  })
  afterEach(async () => {
    delete g.__omniSqlApp
    await sql.end({ timeout: 5 })
  })

  const settings = async () => {
    const [r] = await getAppDb()<{ org: string; user: string }[]>`
      SELECT coalesce(current_setting('app.org_id', true), '') AS org, coalesce(current_setting('app.user_id', true), '') AS "user"`
    return r
  }

  it('is set inside and gone after commit and after an error', async () => {
    const orgId = randomUUID()
    const userId = randomUUID()
    const inside = await inAppTx(orgId, userId, async (tx) => (await tx`SELECT current_setting('app.org_id') AS org, current_setting('app.user_id') AS "user"`)[0])
    expect(inside).toEqual({ org: orgId, user: userId })
    expect(await settings()).toEqual({ org: '', user: '' })
    await expect(withUser(userId, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(await settings()).toEqual({ org: '', user: '' })
  })
})
