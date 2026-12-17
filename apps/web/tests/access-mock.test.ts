import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { capabilitiesFor, type ContentOp, type GrantAccess, type OrgAccess } from '@omnimetrics/types'
import { ADMIN_HAS_ALL, ITEM_TWICE, NOT_MEMBER, PERSON_TWICE, PersonGrantsSchema, TargetGrantsSchema } from '@/lib/portal/grant-logic'
import { mockPortal } from '@/lib/portal/mock'
import { MOCK_YOU, db, resetMockAdmin } from '@/lib/portal/mock/admin-store'
import { resetMockContent } from '@/lib/portal/mock/content'
import { resetMockGrants } from '@/lib/portal/mock/grants'
import { resetMockVersions } from '@/lib/portal/mock/versions'
import { reduceAccess } from '@/lib/portal/preview'

// The mock enforces the same per-node rules as pg (pg: tests/integration/grants.itest.ts), and the access routes
// validate their input and stay Admin-only.

let preview: string | undefined
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (k: string) => (k === 'omni_preview_role' && preview ? { value: preview } : undefined) }) }))
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'real-1', username: 'jay', email: 'j@mock.invalid' }) }))

const org = (slug: string): OrgAccess => ({ org: { id: `mock-org-${slug}`, slug, name: slug === 'worldrisk' ? 'WorldRisk' : 'ADARS', status: 'active' }, role: 'admin', isPlatform: false, capabilities: capabilitiesFor('admin', false) })
const admin = org('worldrisk')
const you = reduceAccess(org('worldrisk'), 'user') // what "Preview as user" hands the portal
const actor = { id: 'real-1', username: 'jay' }

const tree = (who: OrgAccess) => mockPortal.content.tree(who)
const idOf = async (name: string, who = admin) => (await tree(who)).find((n) => n.name === name)!.id
const give = async (name: string, access: GrantAccess, userId = MOCK_YOU) =>
  mockPortal.access.setNode(admin, actor, await idOf(name), { grants: [{ userId, access }] })
const apply = (who: OrgAccess, op: ContentOp) => mockPortal.content.apply(who, op)

beforeEach(() => {
  resetMockAdmin()
  resetMockContent()
  resetMockGrants()
  resetMockVersions()
  preview = undefined
})

describe('mock portal: the preview identity "you"', () => {
  it('is a User member of both organisations, listed in Users with no grants', async () => {
    for (const c of [admin, org('adars')]) {
      const list = await mockPortal.users.list(c)
      expect(list.ok && list.members.find((m) => m.username === 'you')).toMatchObject({ role: 'user', active: true, grantsSummary: 'No grants yet' })
    }
  })
  it('sees nothing until given access', async () => {
    expect(await tree(you)).toEqual([])
    expect(await mockPortal.dashboards.get(you, (await tree(admin)).find((n) => n.kind === 'dashboard')!.id)).toBeNull()
  })
  it('As Admin on one folder: edits there and nowhere else', async () => {
    expect(await give('Domestic', 'edit')).toMatchObject({ ok: true })
    const nodes = await tree(you)
    const domestic = await idOf('Domestic')
    expect(nodes.find((n) => n.id === domestic)?.canEdit).toBe(true)
    expect(nodes.find((n) => n.name === 'Fleet Operations')).not.toHaveProperty('canEdit') // ancestor: name only
    expect(nodes.some((n) => n.name === 'Cross-border' || n.name === 'Maintenance')).toBe(false)

    const made = await apply(you, { op: 'create', kind: 'dashboard', parentId: domestic, name: 'Mine' })
    expect(made.ok).toBe(true)
    if (!made.ok) return
    expect(made.nodes.some((n) => n.name === 'Maintenance')).toBe(false) // the reply is filtered too
    expect((await mockPortal.dashboards.saveVersion(you, made.createdId!, { restore: 1 }, 'you')).ok).toBe(true)
    expect(await apply(you, { op: 'create', kind: 'dashboard', parentId: await idOf('Fleet Operations'), name: 'No' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await apply(you, { op: 'create', kind: 'folder', parentId: null, name: 'No' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await apply(you, { op: 'rename', id: await idOf('Maintenance'), name: 'No' })).toMatchObject({ ok: false, code: 'not_found' })
    expect(await mockPortal.access.setNode(you, actor, domestic, { grants: [] })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await mockPortal.access.account(you)).toMatchObject({ ok: false, code: 'not_found' })
    expect(await mockPortal.users.list(you)).toMatchObject({ ok: false })
  })
  it('As User on a folder: reads, never writes, and cannot read the access list', async () => {
    await give('Domestic', 'view')
    const domestic = await idOf('Domestic')
    const board = (await tree(you)).find((n) => n.parentId === domestic && n.kind === 'dashboard')!.id
    expect(await mockPortal.dashboards.get(you, board)).toMatchObject({ yourAccess: 'view', grants: [] })
    await expect(mockPortal.dashboards.versions(you, board)).rejects.toThrow('forbidden')
    expect(await apply(you, { op: 'rename', id: board, name: 'x' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await mockPortal.access.node(you, domestic)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await mockPortal.access.node(you, await idOf('Maintenance'))).toMatchObject({ ok: false, code: 'not_found' })
  })
  it('an edit grant lets them READ the list of their node (Y2), without the member picker', async () => {
    await give('Domestic', 'edit')
    const r = await mockPortal.access.node(you, await idOf('Domestic'))
    expect(r).toMatchObject({ ok: true, view: { canManage: false, members: [], direct: [{ username: 'you', access: 'edit' }] } })
  })
  it('a suspended member keeps the grant, and it applies again on reactivation (Y4)', async () => {
    await mockPortal.users.update(admin, actor, MOCK_YOU, { active: false })
    expect(await give('Domestic', 'view')).toMatchObject({ ok: true })
    expect(await tree(you)).toEqual([])
    await mockPortal.users.update(admin, actor, MOCK_YOU, { active: true })
    expect((await tree(you)).length).toBeGreaterThan(0)
  })
})

describe('mock access API', () => {
  it('a folder shows its direct grants and the inherited ones with their source', async () => {
    await mockPortal.access.setAccount(admin, actor, { grants: [{ userId: MOCK_YOU, access: 'view' }] })
    const r = await mockPortal.access.node(admin, await idOf('Domestic'))
    expect(r.ok && r.view.direct).toEqual([])
    expect(r.ok && r.view.inherited.map((i) => [i.username, i.access, i.source])).toEqual([
      ['maria.mock', 'view', 'Folder: Fleet Operations'],
      ['sam.mock', 'edit', 'Folder: Fleet Operations'],
      ['you', 'view', 'Everything in this account'],
    ])
  })
  it('per person: replaces their grants and account-wide level, keeping grants on deleted items', async () => {
    const [domestic, tyres] = [await idOf('Domestic'), await idOf('Tyres')]
    expect(await mockPortal.access.setPerson(admin, actor, MOCK_YOU, { account: 'view', grants: [{ nodeId: domestic, access: 'edit' }, { nodeId: tyres, access: 'view' }] })).toMatchObject({ ok: true })
    const del = await apply(admin, { op: 'delete', id: tyres })
    expect(del.ok).toBe(true)
    const after = await mockPortal.access.setPerson(admin, actor, MOCK_YOU, { account: null, grants: [] })
    expect(after).toMatchObject({ ok: true, view: { account: null, grants: [], isAdmin: false } })
    await apply(admin, { op: 'restore', batchId: (del as { batchId: string }).batchId })
    const back = await mockPortal.access.person(admin, MOCK_YOU)
    expect(back.ok && back.view.grants.map((x) => [x.path, x.access])).toEqual([['Maintenance / Tyres', 'view']])
  })
  it('refuses duplicates, non-members, Admin targets and deleted items', async () => {
    const domestic = await idOf('Domestic')
    const set = (grants: { userId: string; access: GrantAccess }[], id = domestic) => mockPortal.access.setNode(admin, actor, id, { grants })
    const row = { userId: MOCK_YOU, access: 'view' as const }
    expect(await set([row, row])).toMatchObject({ ok: false, code: 'invalid', error: PERSON_TWICE })
    const foreign = await set([{ userId: 'u-ana', access: 'view' }]) // exists in ADARS only
    expect(foreign).toMatchObject({ ok: false, code: 'invalid', error: NOT_MEMBER })
    expect(await set([{ userId: 'u-nobody', access: 'view' }])).toEqual(foreign)
    const missing = await set([row], 'no-such-node')
    expect(missing).toMatchObject({ ok: false, code: 'not_found' })
    expect(await set([row], (await tree(org('adars')))[0]!.id)).toEqual(missing)

    const maria = await mockPortal.access.setNode(org('adars'), actor, (await tree(org('adars')))[0]!.id, { grants: [{ userId: 'u-maria', access: 'view' }] })
    expect(maria).toMatchObject({ ok: false, error: ADMIN_HAS_ALL })
    expect(await mockPortal.access.setPerson(org('adars'), actor, 'u-maria', { account: null, grants: [] })).toMatchObject({ ok: false, error: ADMIN_HAS_ALL })
    expect(await mockPortal.access.person(org('adars'), 'u-maria')).toMatchObject({ ok: true, view: { isAdmin: true, grants: [], nodes: [] } })
    expect(await mockPortal.access.person(admin, 'u-ana')).toEqual(await mockPortal.access.person(admin, 'u-nobody'))
    expect(await mockPortal.access.setPerson(admin, actor, MOCK_YOU, { account: null, grants: [{ nodeId: domestic, access: 'view' }, { nodeId: domestic, access: 'edit' }] })).toMatchObject({ ok: false, error: ITEM_TWICE })

    await apply(admin, { op: 'delete', id: domestic })
    expect(await set([row])).toEqual(missing)
    expect(await mockPortal.access.setPerson(admin, actor, MOCK_YOU, { account: null, grants: [{ nodeId: domestic, access: 'view' }] })).toEqual(missing)
  })
  it('writes one audit row per change: node, person, old and new level', async () => {
    const domestic = await idOf('Domestic')
    await give('Domestic', 'view')
    await give('Domestic', 'edit')
    await give('Domestic', 'edit') // unchanged: no row
    await mockPortal.access.setNode(admin, actor, domestic, { grants: [] })
    expect(db().audit.filter((a) => a.action === 'grant.change').map((a) => JSON.parse(a.detail))).toEqual([
      { nodeId: domestic, userId: MOCK_YOU, from: null, to: 'view' },
      { nodeId: domestic, userId: MOCK_YOU, from: 'view', to: 'edit' },
      { nodeId: domestic, userId: MOCK_YOU, from: 'edit', to: null },
    ])
  })
  it('the schemas accept only view and edit and no extra fields', () => {
    expect(TargetGrantsSchema.safeParse({ grants: [{ userId: 'u', access: 'view' }] }).success).toBe(true)
    for (const bad of [{}, { grants: [{ userId: 'u', access: 'owner' }] }, { grants: [{ userId: '', access: 'view' }] }, { grants: [{ principal: 'u', access: 'view' }] }, { grants: [], extra: 1 }]) {
      expect(TargetGrantsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
    expect(PersonGrantsSchema.safeParse({ account: null, grants: [] }).success).toBe(true)
    for (const bad of [{ grants: [] }, { account: 'none', grants: [] }, { account: null, grants: [{ userId: 'u', access: 'view' }] }]) {
      expect(PersonGrantsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('promotion deletes grants (Y3)', () => {
  const changes = () => db().audit.filter((a) => a.action === 'grant.change').map((a) => JSON.parse(a.detail))
  const setRole = (role: 'admin' | 'user') => mockPortal.users.update(admin, actor, MOCK_YOU, { role })

  it('grant, promote: the grants are gone and audited; demoted again, the person sees nothing', async () => {
    const domestic = await idOf('Domestic')
    await mockPortal.users.update(admin, actor, 'u-sam', { role: 'admin' }) // a second Admin, so "you" can be demoted
    await give('Domestic', 'edit')
    await mockPortal.access.setAccount(admin, actor, { grants: [{ userId: MOCK_YOU, access: 'view' }] })
    const before = changes().length
    expect(await setRole('admin')).toMatchObject({ ok: true })
    const removed = changes().slice(before)
    expect(removed).toHaveLength(2)
    expect(removed).toEqual(expect.arrayContaining([
      { nodeId: domestic, userId: MOCK_YOU, from: 'edit', to: null },
      { nodeId: null, userId: MOCK_YOU, from: 'view', to: null },
    ]))
    expect(await setRole('user')).toMatchObject({ ok: true, member: { grantsSummary: 'No grants yet' } })
    expect(await tree(you)).toEqual([])
    expect(await mockPortal.access.person(admin, MOCK_YOU)).toMatchObject({ ok: true, view: { account: null, grants: [] } })
  })
  it('promoting a person with no grants writes no grant audit row', async () => {
    expect(await setRole('admin')).toMatchObject({ ok: true })
    expect(changes()).toEqual([])
  })
})

describe('access routes', () => {
  const req = (body?: unknown, ct = 'application/json') =>
    new NextRequest('http://localhost/x', body === undefined ? {} : { method: 'PUT', headers: { 'content-type': ct }, body: JSON.stringify(body) })
  const P = <T extends object>(x: T) => ({ params: Promise.resolve({ orgSlug: 'worldrisk', ...x }) })
  const routes = async () => ({
    node: await import('@/app/api/portal/o/[orgSlug]/access/nodes/[nodeId]/route'),
    account: await import('@/app/api/portal/o/[orgSlug]/access/account/route'),
    person: await import('@/app/api/portal/o/[orgSlug]/access/users/[userId]/route'),
  })

  it('an Admin reads and writes all three', async () => {
    const r = await routes()
    preview = 'admin'
    const nodeId = await idOf('Domestic')
    expect((await r.node.GET(req(), P({ nodeId }))).status).toBe(200)
    expect((await r.node.PUT(req({ grants: [{ userId: MOCK_YOU, access: 'edit' }] }), P({ nodeId }))).status).toBe(200)
    expect((await r.account.PUT(req({ grants: [] }), P({}))).status).toBe(200)
    const person = await r.person.GET(req(), P({ userId: MOCK_YOU }))
    expect((await person.json()).view.grants).toMatchObject([{ nodeId, access: 'edit' }])
    expect((await r.person.PUT(req({ account: 'view', grants: [] }), P({ userId: MOCK_YOU }))).status).toBe(200)
  })
  it('invalid bodies are 400, a wrong content type is 415, unknown ids are 404', async () => {
    const r = await routes()
    const nodeId = await idOf('Domestic')
    expect((await r.node.PUT(req({ grants: [{ userId: 'u', access: 'owner' }] }), P({ nodeId }))).status).toBe(400)
    expect((await r.account.PUT(req({}), P({}))).status).toBe(400)
    expect((await r.person.PUT(req({ grants: [] }), P({ userId: MOCK_YOU }))).status).toBe(400)
    expect((await r.node.PUT(req({ grants: [] }, 'text/plain'), P({ nodeId }))).status).toBe(415)
    expect((await r.node.PUT(req({ grants: [] }), P({ nodeId: 'nope' }))).status).toBe(404)
    expect((await r.person.GET(req(), P({ userId: 'nope' }))).status).toBe(404)
  })
  it('a User gets 404 on account and person, 403 on writing a node', async () => {
    const r = await routes()
    await give('Domestic', 'edit')
    const nodeId = await idOf('Domestic')
    preview = 'user'
    expect((await r.account.GET(req(), P({}))).status).toBe(404)
    expect((await r.account.PUT(req({ grants: [] }), P({}))).status).toBe(404)
    expect((await r.person.GET(req(), P({ userId: MOCK_YOU }))).status).toBe(404)
    expect((await r.person.PUT(req({ account: 'edit', grants: [] }), P({ userId: MOCK_YOU }))).status).toBe(404)
    expect((await r.node.GET(req(), P({ nodeId }))).status).toBe(200) // Y2: read-only
    expect((await r.node.PUT(req({ grants: [] }), P({ nodeId }))).status).toBe(403)
  })
  it('the older dashboard grants URL still works, by username', async () => {
    const { GET, PUT } = await import('@/app/api/portal/o/[orgSlug]/dashboards/[nodeId]/grants/route')
    const nodeId = (await tree(admin)).find((n) => n.kind === 'dashboard')!.id
    const shown = (await (await GET(req(), P({ nodeId }))).json()).grants
    const mine = { principal: 'you', kind: 'user', access: 'view', via: 'Direct grant' }
    const saved = await PUT(req({ grants: [...shown, mine] }), P({ nodeId }))
    expect(saved.status).toBe(200)
    expect((await saved.json()).grants).toContainEqual(mine)
  })
})
