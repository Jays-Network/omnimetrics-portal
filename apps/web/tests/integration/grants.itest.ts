import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GrantAccess } from '@omnimetrics/types'
import * as datasetsRepo from '@/lib/datasets/pg'
import { ADMIN_HAS_ALL, NOT_MEMBER, PERSON_TWICE } from '@/lib/portal/grant-logic'
import * as content from '@/lib/portal/pg/content'
import { withOrg } from '@/lib/portal/pg/context'
import * as dashboards from '@/lib/portal/pg/dashboards'
import * as grants from '@/lib/portal/pg/grants'
import type { OrgCtx } from '@/lib/portal/pg/org'
import * as users from '@/lib/portal/pg/users'
import { startWorld, type World } from './harness'

// Stage 5c: the grant APIs against the real tables. The same rules on the mock: tests/access-mock.test.ts.

let w: World
let admin: OrgCtx
let editor: OrgCtx
let reader: OrgCtx
let top: string
let open: string
let closed: string
let board: string

const by = (ctx: OrgCtx) => ({ id: ctx.userId, username: 'actor' })
const make = async (kind: 'folder' | 'dashboard', parentId: string | null, name: string, ctx = admin) => {
  const r = await content.apply(ctx, { op: 'create', kind, parentId, name })
  if (!r.ok) throw new Error(r.error)
  return r.createdId!
}
const ids = async (ctx: OrgCtx) => (await content.tree(ctx)).map((n) => n.id).sort()
const row = (userId: string, access: GrantAccess) => ({ userId, access })
const setNode = (nodeId: string, ...rows: { userId: string; access: GrantAccess }[]) => grants.setNode(admin, by(admin), nodeId, { grants: rows })
const stored = (userId: string) =>
  withOrg(admin, (tx) => tx<{ node_id: string | null; access: string }[]>`SELECT node_id, access FROM app_grants WHERE org_id = ${admin.org.id} AND user_id = ${userId}`)
const audits = () =>
  withOrg(admin, async (tx) =>
    (await tx<{ user_id: string; target_id: string; detail: unknown }[]>`
      SELECT user_id, target_id, detail FROM app_audit_log WHERE org_id = ${admin.org.id} AND action = 'grant.change' ORDER BY id`).map((r) => ({ ...r })))

beforeEach(async () => {
  w = await startWorld()
  admin = await w.ctx(w.aAdmin)
  editor = await w.ctx(w.aEditor)
  reader = await w.ctx(w.aReader)
  top = await make('folder', null, `G ${randomUUID().slice(0, 8)}`)
  open = await make('folder', top, 'Open')
  closed = await make('folder', top, 'Closed')
  board = await make('dashboard', open, 'Board')
})
afterEach(() => w.close())

describe('grant APIs', () => {
  it('a folder grant, a dashboard grant and an account-wide grant each reach exactly what they should', async () => {
    expect(await setNode(open, row(w.aReader.id, 'view'))).toMatchObject({ ok: true, view: { direct: [{ userId: w.aReader.id, access: 'view' }] } })
    expect(await ids(reader)).toEqual([top, open, board].sort())
    expect(await setNode(open)).toMatchObject({ ok: true })
    expect(await ids(reader)).toEqual([])
    expect(await setNode(board, row(w.aReader.id, 'edit'))).toMatchObject({ ok: true })
    expect((await dashboards.get(reader, board))!.yourAccess).toBe('edit')
    expect(await grants.setAccount(admin, by(admin), { grants: [row(w.aEditor.id, 'view')] })).toMatchObject({ ok: true })
    expect(await ids(editor)).toEqual([top, open, closed, board].sort())
    const shown = await grants.node(admin, board)
    expect(shown.ok && shown.view.inherited).toMatchObject([{ userId: w.aEditor.id, access: 'view', source: 'Everything in this account' }])
  })

  it('replace semantics: a save is the complete list, and an unchanged one writes nothing', async () => {
    await setNode(open, row(w.aReader.id, 'view'), row(w.aEditor.id, 'edit'))
    await setNode(closed, row(w.aReader.id, 'view'))
    const before = (await audits()).length
    await setNode(open, row(w.aReader.id, 'view'), row(w.aEditor.id, 'edit'))
    expect(await audits()).toHaveLength(before)
    await setNode(open, row(w.aEditor.id, 'view'))
    expect(await stored(w.aEditor.id)).toEqual([{ node_id: open, access: 'view' }])
    expect(await stored(w.aReader.id)).toEqual([{ node_id: closed, access: 'view' }]) // the other node is untouched
  })

  it('per person: lists paths, replaces everything of that person only, keeps grants on deleted items', async () => {
    await setNode(open, row(w.aEditor.id, 'edit'))
    expect(await grants.setPerson(admin, by(admin), w.aReader.id, { account: 'view', grants: [{ nodeId: closed, access: 'edit' }, { nodeId: board, access: 'view' }] })).toMatchObject({ ok: true })
    const seen = await grants.person(admin, w.aReader.id)
    expect(seen).toMatchObject({ ok: true, view: { account: 'view', isAdmin: false } })
    expect(seen.ok && seen.view.grants.map((g) => [g.path.split(' / ').slice(1).join(' / '), g.access])).toEqual([['Closed', 'edit'], ['Open / Board', 'view']])
    await content.apply(admin, { op: 'delete', id: closed })
    expect(await grants.setPerson(admin, by(admin), w.aReader.id, { account: null, grants: [] })).toMatchObject({ ok: true, view: { account: null, grants: [] } })
    expect(await stored(w.aReader.id)).toEqual([{ node_id: closed, access: 'edit' }])
    expect(await stored(w.aEditor.id)).toEqual([{ node_id: open, access: 'edit' }])
  })

  it('nearest grant wins, including narrowing, and a narrower grant blocks deleting the folder above', async () => {
    await grants.setAccount(admin, by(admin), { grants: [row(w.aEditor.id, 'edit')] })
    await setNode(board, row(w.aEditor.id, 'view'))
    expect((await dashboards.get(editor, board))!.yourAccess).toBe('view')
    expect(await content.apply(editor, { op: 'delete', id: open })).toMatchObject({ ok: false, code: 'forbidden' })
    await setNode(board)
    expect(await content.apply(editor, { op: 'delete', id: open })).toMatchObject({ ok: true })
  })

  it('only Admins grant or revoke; a User with an edit grant only reads the list of their node (Y2)', async () => {
    await setNode(open, row(w.aEditor.id, 'edit'), row(w.aReader.id, 'view'))
    expect(await grants.node(editor, open)).toMatchObject({ ok: true, view: { canManage: false, members: [] } })
    expect(await grants.node(reader, open)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await grants.node(editor, closed)).toMatchObject({ ok: false, code: 'not_found' })
    for (const who of [editor, reader]) {
      expect(await grants.setNode(who, by(who), open, { grants: [] })).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await grants.account(who)).toMatchObject({ ok: false, code: 'not_found' })
      expect(await grants.setAccount(who, by(who), { grants: [] })).toMatchObject({ ok: false, code: 'not_found' })
      expect(await grants.person(who, w.aReader.id)).toMatchObject({ ok: false, code: 'not_found' })
      expect(await grants.setPerson(who, by(who), w.aReader.id, { account: 'edit', grants: [] })).toMatchObject({ ok: false, code: 'not_found' })
    }
    expect((await stored(w.aReader.id))).toEqual([{ node_id: open, access: 'view' }])
  })

  it('refuses another account’s member and node with the same text as a missing one', async () => {
    const foreignMember = await setNode(open, row(w.bAdmin.id, 'view'))
    expect(foreignMember).toEqual({ ok: false, code: 'invalid', error: NOT_MEMBER })
    expect(await setNode(open, row(randomUUID(), 'view'))).toEqual(foreignMember)
    expect(await setNode(open, row(w.nobody.id, 'view'))).toEqual(foreignMember) // a login with no membership at all

    const b = await w.ctx(w.bAdmin, w.orgB.slug)
    const theirs = await make('folder', null, `B ${randomUUID().slice(0, 8)}`, b)
    const missing = await setNode(randomUUID(), row(w.aReader.id, 'view'))
    expect(missing).toMatchObject({ ok: false, code: 'not_found' })
    expect(await setNode(theirs, row(w.aReader.id, 'view'))).toEqual(missing)
    expect(await grants.setPerson(admin, by(admin), w.aReader.id, { account: null, grants: [{ nodeId: theirs, access: 'view' }] })).toEqual(missing)
  })

  it('refuses duplicates and Admin targets (Y3), and accepts a suspended member (Y4)', async () => {
    expect(await setNode(open, row(w.aReader.id, 'view'), row(w.aReader.id, 'edit'))).toMatchObject({ ok: false, error: PERSON_TWICE })
    expect(await setNode(open, row(w.aAdmin.id, 'view'))).toMatchObject({ ok: false, error: ADMIN_HAS_ALL })
    expect(await grants.setPerson(admin, by(admin), w.aAdmin.id, { account: null, grants: [] })).toMatchObject({ ok: false, error: ADMIN_HAS_ALL })
    expect(await grants.person(admin, w.aAdmin.id)).toMatchObject({ ok: true, view: { isAdmin: true, grants: [] } })
    expect(await users.update(admin, by(admin), w.aReader.id, { active: false })).toMatchObject({ ok: true })
    expect(await setNode(open, row(w.aReader.id, 'view'))).toMatchObject({ ok: true })
  })

  it('refuses a deleted node (Y5)', async () => {
    await content.apply(admin, { op: 'delete', id: open })
    for (const id of [open, board]) {
      expect(await setNode(id, row(w.aReader.id, 'view'))).toMatchObject({ ok: false, code: 'not_found' })
      expect(await grants.node(admin, id)).toMatchObject({ ok: false, code: 'not_found' })
    }
    expect(await stored(w.aReader.id)).toEqual([])
  })

  it('writes one audit row per change, with node id, user id and old and new level only', async () => {
    await setNode(open, row(w.aReader.id, 'view'))
    await setNode(open, row(w.aReader.id, 'edit'))
    await grants.setAccount(admin, by(admin), { grants: [row(w.aReader.id, 'view')] })
    await setNode(open)
    const change = (nodeId: string | null, from: GrantAccess | null, to: GrantAccess | null) =>
      ({ user_id: w.aAdmin.id, target_id: nodeId ?? 'account', detail: { nodeId, userId: w.aReader.id, from, to } })
    expect(await audits()).toEqual([change(open, null, 'view'), change(open, 'view', 'edit'), change(null, null, 'view'), change(open, 'edit', null)])
  })

  it('end to end: As Admin on a folder, the User creates a dashboard inside it and nothing else', async () => {
    expect(await setNode(open, row(w.aEditor.id, 'edit'))).toMatchObject({ ok: true })
    const mine = await make('dashboard', open, 'Mine', editor)
    expect((await dashboards.saveVersion(editor, mine, { restore: 1 }, 'x')).ok).toBe(true)
    expect(await content.apply(editor, { op: 'create', kind: 'folder', parentId: null, name: 'Top' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await content.apply(editor, { op: 'create', kind: 'dashboard', parentId: closed, name: 'No' })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await grants.setNode(editor, by(editor), mine, { grants: [] })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await users.list(editor)).toMatchObject({ ok: false, code: 'not_found' })
    expect(await users.add(editor, by(editor), { username: 'e2e.nope', email: 'e2e.nope@example.test', role: 'user' })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await datasetsRepo.list(editor)).toMatchObject({ ok: false, code: 'not_found' })
  })
})

describe('promotion deletes grants (Y3)', () => {
  const setRole = (role: 'admin' | 'user') => users.update(admin, by(admin), w.aReader.id, { role })

  it('grant, promote: the rows are gone and audited; demoted again, the person sees nothing', async () => {
    await setNode(open, row(w.aReader.id, 'edit'), row(w.aEditor.id, 'view'))
    await setNode(closed, row(w.aReader.id, 'view'))
    await grants.setAccount(admin, by(admin), { grants: [row(w.aReader.id, 'view')] })
    await content.apply(admin, { op: 'delete', id: closed }) // a grant on a deleted item goes too
    const before = (await audits()).length
    expect(await setRole('admin')).toMatchObject({ ok: true })
    expect(await stored(w.aReader.id)).toEqual([])
    expect(await stored(w.aEditor.id)).toEqual([{ node_id: open, access: 'view' }]) // nobody else is touched
    const removed = (await audits()).slice(before)
    expect(removed).toHaveLength(3)
    expect(removed.map((r) => r.detail)).toEqual(expect.arrayContaining([
      { nodeId: open, userId: w.aReader.id, from: 'edit', to: null },
      { nodeId: closed, userId: w.aReader.id, from: 'view', to: null },
      { nodeId: null, userId: w.aReader.id, from: 'view', to: null },
    ]))
    expect(await setRole('user')).toMatchObject({ ok: true })
    expect(await ids(await w.ctx(w.aReader))).toEqual([])
  })

  it('promoting a person with no grants writes no grant audit row', async () => {
    const before = (await audits()).length
    expect(await setRole('admin')).toMatchObject({ ok: true })
    expect(await audits()).toHaveLength(before)
  })
})
