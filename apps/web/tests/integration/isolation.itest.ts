import { randomBytes, randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentOp } from '@omnimetrics/types'
import * as account from '@/lib/portal/pg/account'
import * as content from '@/lib/portal/pg/content'
import * as dashboards from '@/lib/portal/pg/dashboards'
import * as datasets from '@/lib/portal/pg/datasets'
import * as grants from '@/lib/portal/pg/grants'
import { columnsDriver } from '@/lib/datasets/introspect'
import { driver } from '@/lib/integrations/test-connection'
import * as integrations from '@/lib/portal/pg/integrations'
import { NotFound } from '@/lib/portal/pg/errors'
import * as org from '@/lib/portal/pg/org'
import * as organisations from '@/lib/portal/pg/organisations'
import * as orgs from '@/lib/portal/pg/orgs'
import * as settings from '@/lib/portal/pg/settings'
import * as users from '@/lib/portal/pg/users'
import { connect, startWorld, type Person, type World } from './harness'
import { committedHost } from './hosts-fixture'

// The core of stage 2a: with A's ctx, B's ids behave exactly like ids that do not exist.

// For the integration functions. Set on process.env directly: other entries unstub all stubbed variables.
process.env.INTEGRATION_KEYS = `itest:${randomBytes(32).toString('base64')}`

// Not localhost (stored integrations may not point at this machine). Never resolves: no test here connects for real.
const HOST = 'iso.itest.invalid'
let removeIsoHost: (() => Promise<void>) | undefined
beforeAll(async () => { removeIsoHost = await committedHost(HOST) })
afterAll(async () => { await removeIsoHost?.() })

const DS_RELATION = 'reporting.units'
const source = (name: string) => ({ name, kind: 'postgres' as const, host: HOST, port: 5432, database: 'portal_test', relations: [], sslMode: 'disable' as const, username: 'iso_user', credentials: 'iso-password' })

let w: World
/** Ids in organisation B (and one dashboard in A to aim cross-references from). */
let b: { folder: string; dash: string; deletedBatch: string; integration: string; dsIntegration: string; dataset: string }
let a: { folder: string; dash: string }
let actors: org.OrgCtx[] // A admin, A editor (a User with an account-wide edit grant), A reader (a User with a view grant)
let directorA: org.OrgCtx // the director standing in A (A's admin manages datasets too; the matrix covers both)

async function seed() {
  const bCtx = await w.ctx(w.bAdmin, w.orgB.slug)
  const aCtx = await w.ctx(w.aAdmin)
  const make = async (ctx: org.OrgCtx, kind: 'folder' | 'dashboard', parentId: string | null, name: string) => {
    const r = await content.apply(ctx, { op: 'create', kind, parentId, name })
    if (!r.ok) throw new Error(r.error)
    return r.createdId!
  }
  const tag = randomUUID().slice(0, 8)
  const bFolder = await make(bCtx, 'folder', null, `B secret ${tag}`)
  const bDash = await make(bCtx, 'dashboard', bFolder, 'B secret board')
  await dashboards.saveVersion(bCtx, bDash, { restore: 1 }, 'b') // v2 exists only in B
  await w.grant(w.orgB.id, w.bAdmin.id, bDash, 'view')
  const gone = await make(bCtx, 'dashboard', bFolder, 'B deleted board')
  const del = await content.apply(bCtx, { op: 'delete', id: gone })
  if (!del.ok) throw new Error(del.error)
  const made = await integrations.save(bCtx, as(bCtx), source(`B secret source ${tag}`))
  if (!made.ok) throw new Error(made.error)
  // a dataset of B, over a connection of B that allows one relation (a dataset needs the relation on the list)
  const bDirector = await w.ctx(w.director, w.orgB.slug)
  const dsSource = await integrations.save(bCtx, as(bCtx), { ...source(`B secret dataset source ${tag}`), relations: [DS_RELATION] })
  if (!dsSource.ok) throw new Error(dsSource.error)
  const ds = await datasets.create(bDirector, as(bDirector), { key: 'b_secret', label: 'B secret dataset', integrationId: dsSource.row.id, relation: DS_RELATION })
  if (!ds.ok) throw new Error(ds.error)
  b = { folder: bFolder, dash: bDash, deletedBatch: del.batchId!, integration: made.row.id, dsIntegration: dsSource.row.id, dataset: ds.dataset.id }
  const set = await settings.set(bCtx, as(bCtx), 'org', { dateFormat: 'MDY' })
  if (!set.ok) throw new Error(set.error)

  const aFolder = await make(aCtx, 'folder', null, `A ${tag}`)
  a = { folder: aFolder, dash: await make(aCtx, 'dashboard', aFolder, 'A board') }
  await w.grant(w.orgA.id, w.aEditor.id, null, 'edit')
  await w.grant(w.orgA.id, w.aReader.id, null, 'view')
  actors = [aCtx, await w.ctx(w.aEditor), await w.ctx(w.aReader)]
  directorA = await w.ctx(w.director)
}

/** The session actor behind a ctx. */
const as = (ctx: org.OrgCtx) => ({ id: ctx.userId, username: 'actor' })

const snapshot = () =>
  w.asOrg(w.orgB.id, async (tx) => ({
    nodes: await tx`SELECT * FROM app_content_nodes WHERE org_id = ${w.orgB.id} ORDER BY id`,
    versions: await tx`SELECT * FROM app_dashboard_versions WHERE org_id = ${w.orgB.id} ORDER BY id`,
    grants: await tx`SELECT * FROM app_grants WHERE org_id = ${w.orgB.id} ORDER BY id`,
    members: await tx`SELECT * FROM app_memberships WHERE org_id = ${w.orgB.id} ORDER BY id`,
    logins: await tx`SELECT * FROM app_users WHERE id = ${w.bAdmin.id}`,
    settings: await tx`SELECT * FROM app_settings WHERE org_id = ${w.orgB.id} ORDER BY id`,
    audit: await tx`SELECT * FROM app_audit_log WHERE org_id = ${w.orgB.id} ORDER BY id`,
    org: await tx`SELECT * FROM app_orgs WHERE id = ${w.orgB.id}`,
    integrations: await tx`
      SELECT id, name, host, port, database, ssl_mode, relation_allowlist, credential_source, cred_key_id, has_credentials, status, rotated_at, updated_at
        FROM app_integrations WHERE org_id = ${w.orgB.id} ORDER BY id`,
    datasets: await tx`SELECT * FROM app_datasets WHERE org_id = ${w.orgB.id} ORDER BY id`,
    datasetFields: await tx`SELECT * FROM app_dataset_fields WHERE org_id = ${w.orgB.id} ORDER BY dataset_id, column_name`,
  }))

/** A value or the message it threw, so "same answer" can be compared. */
const outcome = (p: Promise<unknown>) => p.then((value) => ({ value }), (e: Error) => ({ threw: e.message }))

/** B's id must answer exactly like a random id, for every A role. */
async function sameAsMissing(call: (ctx: org.OrgCtx, id: string) => Promise<unknown>, foreign: string, missing = randomUUID() as string, who: org.OrgCtx[] = actors) {
  for (const ctx of who) {
    const got = await outcome(call(ctx, foreign))
    expect(got, ctx.role).toEqual(await outcome(call(ctx, missing)))
    expect(JSON.stringify(got), ctx.role).not.toContain('B secret')
    if ('value' in got) {
      const v = got.value as { ok?: boolean; code?: string } | null
      expect(v === null || (v.ok === false && v.code !== 'conflict'), `${ctx.role}: ${JSON.stringify(v)}`).toBe(true)
    } else expect(got.threw).toBe('forbidden') // capability refusal, identical for any id
  }
}

const noForeign = (value: unknown) => {
  const s = JSON.stringify(value)
  for (const secret of [b.folder, b.dash, w.orgB.id, 'B secret', w.bAdmin.username]) expect(s).not.toContain(secret)
}

const contentOps: ((id: string) => ContentOp)[] = [
  (id) => ({ op: 'rename', id, name: 'Hacked' }),
  (id) => ({ op: 'delete', id }),
  (id) => ({ op: 'move', id, parentId: a.folder }),
  (id) => ({ op: 'move', id: a.dash, parentId: id }),
  (id) => ({ op: 'create', kind: 'dashboard', parentId: id, name: 'Planted' }),
]

/** One entry per exported function of the repository modules. A new export fails until it is covered. */
const matrix: Record<string, () => Promise<void>> = {
  'content.tree': async () => {
    for (const ctx of actors) noForeign(await content.tree(ctx))
  },
  'content.apply': async () => {
    for (const op of contentOps) await sameAsMissing((ctx, id) => content.apply(ctx, op(id)), op === contentOps[3] || op === contentOps[4] ? b.folder : b.dash)
    await sameAsMissing((ctx, id) => content.apply(ctx, { op: 'rename', id, name: 'Hacked' }), b.folder)
    await sameAsMissing((ctx, batchId) => content.apply(ctx, { op: 'restore', batchId }), b.deletedBatch, `${randomUUID()}~1`)
  },
  'dashboards.get': async () => {
    await sameAsMissing((ctx, id) => dashboards.get(ctx, id), b.dash)
    for (const ctx of actors) noForeign(await dashboards.get(ctx, a.dash))
  },
  'dashboards.versions': async () => sameAsMissing((ctx, id) => dashboards.versions(ctx, id), b.dash),
  'dashboards.saveVersion': async () => {
    await sameAsMissing((ctx, id) => dashboards.saveVersion(ctx, id, { restore: 1 }, 'x'), b.dash)
    await sameAsMissing((ctx, id) => dashboards.saveVersion(ctx, id, { spec: { v: 3, panels: [] } }, 'x'), b.dash)
    // version 2 exists only on B's dashboard
    expect(await dashboards.saveVersion(actors[0]!, a.dash, { restore: 2 }, 'x')).toMatchObject({ ok: false, code: 'not_found' })
  },
  'dashboards.grants': async () => {
    await sameAsMissing((ctx, id) => dashboards.grants(ctx, id), b.dash)
    noForeign(await dashboards.grants(actors[0]!, a.dash))
  },
  'dashboards.setGrants': async () => {
    await sameAsMissing((ctx, id) => dashboards.setGrants(ctx, id, []), b.dash)
    // B's user cannot be granted in A, and answers like a name nobody has
    const row = (principal: string) => [{ principal, kind: 'user' as const, access: 'view' as const, via: 'Direct grant' }]
    const foreign = await dashboards.setGrants(actors[0]!, a.dash, row(w.bAdmin.username))
    expect(foreign).toMatchObject({ ok: false, code: 'invalid' })
    expect(foreign).toEqual(await dashboards.setGrants(actors[0]!, a.dash, row('nobody_has_this_name')))
  },
  'grants.node': async () => {
    await sameAsMissing((ctx, id) => grants.node(ctx, id), b.dash)
    await sameAsMissing((ctx, id) => grants.node(ctx, id), b.folder)
    noForeign(await grants.node(actors[0]!, a.folder))
  },
  'grants.setNode': async () => {
    await sameAsMissing((ctx, id) => grants.setNode(ctx, as(ctx), id, { grants: [] }), b.dash)
    await sameAsMissing((ctx, id) => grants.setNode(ctx, as(ctx), id, { grants: [] }), b.folder)
    // B's user cannot be granted in A, and answers like an id nobody has
    await sameAsMissing((ctx, userId) => grants.setNode(ctx, as(ctx), a.folder, { grants: [{ userId, access: 'view' }] }), w.bAdmin.id)
  },
  'grants.account': async () => {
    noForeign(await grants.account(actors[0]!))
    for (const ctx of actors.slice(1)) expect(await grants.account(ctx)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'grants.setAccount': async () => sameAsMissing((ctx, userId) => grants.setAccount(ctx, as(ctx), { grants: [{ userId, access: 'view' }] }), w.bAdmin.id),
  'grants.person': async () => {
    await sameAsMissing((ctx, id) => grants.person(ctx, id), w.bAdmin.id)
    noForeign(await grants.person(actors[0]!, w.aReader.id))
  },
  'grants.setPerson': async () => {
    await sameAsMissing((ctx, id) => grants.setPerson(ctx, as(ctx), id, { account: 'view', grants: [] }), w.bAdmin.id)
    await sameAsMissing((ctx, nodeId) => grants.setPerson(ctx, as(ctx), w.aReader.id, { account: null, grants: [{ nodeId, access: 'view' }] }), b.folder)
  },
  'orgs.listAccessible': async () => {
    for (const who of [w.aAdmin, w.aEditor, w.aReader]) {
      const list = await orgs.listAccessible({ id: who.id, username: who.username })
      expect(list.map((x) => x.org.slug)).toEqual([w.orgA.slug])
      noForeign(list)
    }
    for (const who of [w.nobody, w.inactive]) expect(await orgs.listAccessible({ id: who.id, username: who.username })).toEqual([])
    const both = await orgs.listAccessible({ id: w.director.id, username: w.director.username })
    expect(both.map((x) => x.org.slug).sort()).toEqual([w.orgB.slug, w.orgA.slug].sort())
    expect(both.every((x) => x.isPlatform)).toBe(true)
  },
  // Takes no ctx: director only, guarded by its callers. It carries counts, never content.
  'orgs.listAll': async () => {
    const all = await orgs.listAll()
    expect(all.map((o) => o.slug)).toEqual(expect.arrayContaining([w.orgA.slug, w.orgB.slug]))
    expect(JSON.stringify(all)).not.toContain('B secret')
  },
  'org.requireOrg': async () => {
    const refused = async (who: Person, slug: string) => expect(org.requireOrg(who, slug)).rejects.toBeInstanceOf(NotFound)
    expect(await org.requireOrg(w.aReader, w.orgA.slug)).toMatchObject({ role: 'user', isPlatform: false, userId: w.aReader.id })
    await refused(w.aAdmin, w.orgB.slug)
    await refused(w.bAdmin, w.orgA.slug)
    await refused(w.aAdmin, 'no-such-org')
    await refused(w.nobody, w.orgA.slug)
    await refused(w.inactive, w.orgA.slug)
    await refused({ id: randomUUID(), username: 'ghost' }, w.orgA.slug)
    await expect(org.requireOrg(w.aReader, w.orgA.slug, 'dashboards.edit')).rejects.toBeInstanceOf(NotFound)
    for (const slug of [w.orgA.slug, w.orgB.slug]) expect(await org.requireOrg(w.director, slug)).toMatchObject({ role: 'admin', isPlatform: true })
  },
  'org.assertOrgCtx': async () => {
    const real = actors[0]!
    expect(() => org.assertOrgCtx(real)).not.toThrow()
    const forged = { ...real, org: { ...real.org, id: w.orgB.id } } as org.OrgCtx
    expect(() => org.assertOrgCtx(forged)).toThrow(/requireOrg/)
    await expect(content.tree(forged)).rejects.toThrow(/requireOrg/)
  },
  'organisations.list': async () => {
    const own = await organisations.list(actors[0]!)
    expect(own.ok && own.orgs.map((o) => o.id)).toEqual([w.orgA.id])
    noForeign(own)
    for (const ctx of actors.slice(1)) expect(await organisations.list(ctx)).toMatchObject({ ok: false, code: 'forbidden' })
  },
  'organisations.create': async () => {
    for (const ctx of actors) expect(await organisations.create(ctx, as(ctx), 'Planted org')).toMatchObject({ ok: false, code: 'forbidden' })
  },
  'organisations.update': async () => sameAsMissing((ctx, id) => organisations.update(ctx, as(ctx), id, { name: 'Hacked', status: 'suspended' }), w.orgB.id),
  'users.list': async () => {
    const mine = await users.list(actors[0]!)
    expect(mine.ok && mine.members.map((m) => m.userId)).toContain(w.aReader.id)
    noForeign(mine)
    for (const ctx of actors.slice(1)) expect(await users.list(ctx)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'users.add': async () => {
    // There is no organisation argument; B's username answers like any other taken one.
    const input = (username: string) => ({ username, email: `${username}-x@example.test`, role: 'admin' as const })
    const admin = actors[0]!
    const foreign = await users.add(admin, as(admin), input(w.bAdmin.username))
    expect(foreign).toMatchObject({ ok: false, code: 'invalid' })
    expect(foreign).toEqual(await users.add(admin, as(admin), input(w.aReader.username)))
    for (const ctx of actors.slice(1)) expect(await users.add(ctx, as(ctx), input('planted.user'))).toMatchObject({ ok: false, code: 'not_found' })
  },
  'users.link': async () => {
    for (const ctx of actors) {
      expect(await users.link(ctx, as(ctx), { username: w.bAdmin.username, role: 'user' })).toMatchObject({ ok: false, code: ctx.role === 'admin' ? 'forbidden' : 'not_found' })
    }
  },
  'users.update': async () => {
    await sameAsMissing((ctx, id) => users.update(ctx, as(ctx), id, { active: false }), w.bAdmin.id)
    await sameAsMissing((ctx, id) => users.update(ctx, as(ctx), id, { role: 'user' }), w.bAdmin.id)
  },
  'account.resetPassword': async () => sameAsMissing((ctx, id) => account.resetPassword(ctx, as(ctx), id), w.bAdmin.id),
  // Takes the session actor, never an id from the request: A's people can only ever reach their own login.
  'account.changePassword': async () => {
    for (const ctx of actors) expect(await account.changePassword(as(ctx), 'not-the-password', 'a-long-new-password')).toMatchObject({ ok: false, code: 'invalid' })
  },
  // Takes the session actor only: A's people can only ever end their own sessions (the snapshot covers B).
  'account.revokeSessions': () =>
    withSessionVersion(async () => {
      const ids = [...actors.map((c) => c.userId), w.bAdmin.id]
      const versions = () =>
        w.asOrg(w.orgA.id, async (tx) => {
          const rows = await tx<{ id: string; v: number }[]>`SELECT id, token_version AS v FROM app_users WHERE id IN ${tx(ids)}`
          return ids.map((id) => rows.find((r) => r.id === id)!.v)
        })
      const before = await versions()
      expect(await account.revokeSessions(as(actors[0]!))).toMatchObject({ ok: true })
      expect(await versions()).toEqual(before.map((v, i) => (i === 0 ? v + 1 : v)))
    }),
  'integrations.list': async () => {
    const admin = await integrations.list(actors[0]!)
    expect(admin.ok).toBe(true)
    noForeign(admin)
    expect(JSON.stringify(admin)).not.toContain(b.integration)
    for (const ctx of actors.slice(1)) expect(await integrations.list(ctx)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'integrations.save': async () => {
    await sameAsMissing((ctx, id) => integrations.save(ctx, as(ctx), { ...source('Taken over'), id }), b.integration)
    for (const ctx of actors.slice(1)) expect(await integrations.save(ctx, as(ctx), source('Planted'))).toMatchObject({ ok: false, code: 'not_found' })
  },
  'integrations.remove': async () => sameAsMissing((ctx, id) => integrations.remove(ctx, as(ctx), id), b.integration),
  'integrations.test': async () => {
    const connect = vi.spyOn(driver, 'connect')
    await sameAsMissing((ctx, id) => integrations.test(ctx, as(ctx), id), b.integration)
    expect(connect).not.toHaveBeenCalled()
    connect.mockRestore()
  },
  'integrations.audit': async () => {
    const admin = await integrations.audit(actors[0]!)
    expect(admin.ok).toBe(true)
    noForeign(admin)
    expect(JSON.stringify(admin)).not.toContain(b.integration)
    for (const ctx of actors.slice(1)) expect(await integrations.audit(ctx)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'integrations.listHosts': async () => {
    noForeign(await integrations.listHosts(actors[0]!))
    for (const ctx of actors.slice(1)) expect(await integrations.listHosts(ctx)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'integrations.addHost': async () => {
    const host = { host: 'planted.itest.invalid', portMin: 5432, portMax: 5432 }
    expect(await integrations.addHost(actors[0]!, as(actors[0]!), host)).toMatchObject({ ok: false, code: 'forbidden' })
    for (const ctx of actors.slice(1)) expect(await integrations.addHost(ctx, as(ctx), host)).toMatchObject({ ok: false, code: 'not_found' })
  },
  'integrations.removeHost': async () => {
    expect(await integrations.removeHost(actors[0]!, as(actors[0]!), randomUUID())).toMatchObject({ ok: false, code: 'forbidden' })
    for (const ctx of actors.slice(1)) expect(await integrations.removeHost(ctx, as(ctx), randomUUID())).toMatchObject({ ok: false, code: 'not_found' })
  },
  'settings.get': async () => {
    for (const ctx of actors) {
      const r = await settings.get(ctx)
      expect(r.ok && r.view.org).toEqual({})
      noForeign(r)
    }
  },
  'settings.set': async () => {
    const [admin, editor, reader] = actors as [org.OrgCtx, org.OrgCtx, org.OrgCtx]
    expect(await settings.set(admin, as(admin), 'org', { dateFormat: 'long' })).toMatchObject({ ok: true })
    for (const ctx of [editor, reader]) expect(await settings.set(ctx, as(ctx), 'org', { dateFormat: 'long' })).toMatchObject({ ok: false, code: 'forbidden' })
    for (const ctx of actors) {
      expect(await settings.set(ctx, as(ctx), 'system', { dateFormat: 'long' })).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await settings.set(ctx, as(ctx), 'user', { dateFormat: 'DMY' })).toMatchObject({ ok: true })
    }
  },
  // Datasets (stage 4b-simplify): organisation admins and the director manage them; Users get not_found. A's admin
  // and the director standing in A both meet B's ids as ids that do not exist (sameAsMissing needs a refusal for every actor,
  // the admin included, and the same answer as a random id).
  'datasets.list': async () => {
    for (const ctx of actors.filter((c) => c.role !== 'admin')) expect(await datasets.list(ctx)).toMatchObject({ ok: false, code: 'not_found' })
    for (const ctx of [actors[0]!, directorA]) {
      const r = await datasets.list(ctx)
      expect(r, ctx.role).toMatchObject({ ok: true, datasets: [] }) // A has none; B's dataset is not listed to A's admin
      noForeign(r)
    }
  },
  'datasets.get': async () => {
    await sameAsMissing((ctx, id) => datasets.get(ctx, id), b.dataset)
    await sameAsMissing((ctx, id) => datasets.get(ctx, id), b.dataset, randomUUID(), [directorA])
  },
  'datasets.create': async () => {
    const make = (ctx: org.OrgCtx, id: string) => datasets.create(ctx, as(ctx), { key: 'planted', label: 'Planted', integrationId: id, relation: DS_RELATION })
    await sameAsMissing(make, b.dsIntegration)
    await sameAsMissing(make, b.dsIntegration, randomUUID(), [directorA])
  },
  'datasets.update': async () => {
    const call = (ctx: org.OrgCtx, id: string) => datasets.update(ctx, as(ctx), id, { label: 'Hacked', hiddenRoles: ['user'] })
    await sameAsMissing(call, b.dataset)
    await sameAsMissing(call, b.dataset, randomUUID(), [directorA])
  },
  'datasets.remove': async () => {
    await sameAsMissing((ctx, id) => datasets.remove(ctx, as(ctx), id), b.dataset)
    await sameAsMissing((ctx, id) => datasets.remove(ctx, as(ctx), id), b.dataset, randomUUID(), [directorA])
  },
  'datasets.updateFields': async () => {
    const call = (ctx: org.OrgCtx, id: string) => datasets.updateFields(ctx, as(ctx), id, [{ column: 'region', listed: true }])
    await sameAsMissing(call, b.dataset)
    await sameAsMissing(call, b.dataset, randomUUID(), [directorA])
  },
  'datasets.syncFields': async () => {
    const read = vi.spyOn(columnsDriver, 'read').mockResolvedValue([{ name: 'region', type: 'text' }])
    await sameAsMissing((ctx, id) => datasets.syncFields(ctx, as(ctx), id), b.dataset)
    await sameAsMissing((ctx, id) => datasets.syncFields(ctx, as(ctx), id), b.dataset, randomUUID(), [directorA])
    expect(read).not.toHaveBeenCalled() // a foreign id never reaches the connector
    read.mockRestore()
  },
  'datasets.catalogue': async () => {
    for (const ctx of [...actors, directorA]) {
      const r = await datasets.catalogue(ctx)
      expect(r).toMatchObject({ ok: true, datasets: [] })
      noForeign(r)
    }
  },
  'datasets.catalogueFor': async () => {
    await sameAsMissing((ctx, id) => datasets.catalogueFor(ctx, id), b.dataset, randomUUID(), [...actors, directorA])
  },
}

/** Needs migration 012 in portal_test. */
async function withSessionVersion<T>(fn: () => Promise<T>): Promise<T> {
  vi.stubEnv('SESSION_VERSION', '1')
  try {
    return await fn()
  } finally {
    vi.unstubAllEnvs()
  }
}

const modules = { account, content, dashboards, datasets, grants, integrations, org, organisations, orgs, settings, users }

type Call = () => Promise<unknown>
const SECRETS = /hashed_?password|\$2[aby]\$/i

describe('no repository function returns a password hash', () => {
  /** One successful call per exported function, with the most privileged caller. A new export fails until it is here. */
  const calls = async (): Promise<Record<string, Call>> => {
    const admin = await w.ctx(w.aAdmin)
    const director = await w.ctx(w.director)
    const me = as(admin)
    const boss = as(director)
    const tag = randomUUID().slice(0, 8)
    const added = await users.add(admin, me, { username: `scan.${tag}`, email: `scan.${tag}@example.test`, role: 'user' })
    if (!added.ok) throw new Error(added.error)
    const member = added.member.userId
    vi.spyOn(driver, 'connect').mockResolvedValue({})
    const kept = await integrations.save(admin, me, source(`Scan kept ${tag}`))
    const doomed = await integrations.save(admin, me, source(`Scan doomed ${tag}`))
    if (!kept.ok || !doomed.ok) throw new Error('integration fixtures')
    let hostId = ''
    vi.spyOn(driver, 'resolve').mockResolvedValue(['203.0.113.10'])
    vi.spyOn(columnsDriver, 'read').mockResolvedValue([{ name: 'region', type: 'text' }, { name: 'amount', type: 'number' }])
    const dsSource = await integrations.save(admin, me, { ...source(`Scan datasets ${tag}`), relations: [DS_RELATION] })
    if (!dsSource.ok) throw new Error('dataset integration fixture')
    const dsMade = await datasets.create(director, boss, { key: `scan_${tag}`, label: `Scan ${tag}`, integrationId: dsSource.row.id, relation: DS_RELATION })
    if (!dsMade.ok) throw new Error('dataset fixture')
    const dsId = dsMade.dataset.id
    return {
      'datasets.list': () => datasets.list(director),
      'datasets.get': () => datasets.get(director, dsId),
      'datasets.create': () => datasets.create(director, boss, { key: `scan_new_${tag}`, label: 'Scan new', integrationId: dsSource.row.id, relation: DS_RELATION }),
      'datasets.update': () => datasets.update(director, boss, dsId, { label: `Scan renamed ${tag}` }),
      'datasets.remove': async () => {
        const gone = await datasets.create(director, boss, { key: `scan_gone_${tag}`, label: 'Scan gone', integrationId: dsSource.row.id, relation: DS_RELATION })
        if (!gone.ok) throw new Error('dataset fixture')
        return datasets.remove(director, boss, gone.dataset.id)
      },
      'datasets.updateFields': async () => (await datasets.syncFields(director, boss, dsId), datasets.updateFields(director, boss, dsId, [{ column: 'region', listed: true }])),
      'datasets.syncFields': () => datasets.syncFields(director, boss, dsId),
      'datasets.catalogue': () => datasets.catalogue(admin),
      'datasets.catalogueFor': () => datasets.catalogueFor(director, dsId),
      'integrations.list': () => integrations.list(admin),
      'integrations.save': () => integrations.save(admin, me, source(`Scan new ${tag}`)),
      'integrations.remove': () => integrations.remove(admin, me, doomed.row.id),
      'integrations.test': () => integrations.test(admin, me, kept.row.id),
      'integrations.audit': () => integrations.audit(admin),
      'integrations.listHosts': () => integrations.listHosts(admin),
      'integrations.addHost': async () => {
        const r = await integrations.addHost(director, boss, { host: `scan-${tag}.itest.invalid`, portMin: 5432, portMax: 5432 })
        if (r.ok) hostId = r.host.id
        return r
      },
      'integrations.removeHost': () => integrations.removeHost(director, boss, hostId), // after addHost
      'content.tree': () => content.tree(admin),
      'content.apply': () => content.apply(admin, { op: 'create', kind: 'folder', parentId: null, name: `Scan ${tag}` }),
      'dashboards.get': () => dashboards.get(admin, a.dash),
      'dashboards.versions': () => dashboards.versions(admin, a.dash),
      'dashboards.saveVersion': () => dashboards.saveVersion(admin, a.dash, { restore: 1 }, 'x'),
      'dashboards.grants': () => dashboards.grants(admin, a.dash),
      'dashboards.setGrants': () => dashboards.setGrants(admin, a.dash, []),
      'grants.node': () => grants.node(admin, a.folder),
      'grants.setNode': () => grants.setNode(admin, me, a.folder, { grants: [{ userId: member, access: 'view' }] }),
      'grants.account': () => grants.account(admin),
      'grants.setAccount': () => grants.setAccount(admin, me, { grants: [{ userId: member, access: 'view' }] }),
      'grants.person': () => grants.person(admin, member),
      'grants.setPerson': () => grants.setPerson(admin, me, member, { account: null, grants: [{ nodeId: a.folder, access: 'edit' }] }),
      'orgs.listAccessible': () => orgs.listAccessible({ id: w.aAdmin.id, username: w.aAdmin.username }),
      'orgs.listAll': () => orgs.listAll(),
      'org.requireOrg': () => org.requireOrg(w.aAdmin, w.orgA.slug),
      'org.assertOrgCtx': async () => org.assertOrgCtx(admin),
      'organisations.list': () => organisations.list(director),
      'organisations.create': () => organisations.create(director, boss, `Scan org ${tag}`),
      'organisations.update': () => organisations.update(director, boss, w.orgA.id, {}),
      'users.list': () => users.list(admin),
      'users.add': async () => added,
      'users.link': () => users.link(director, boss, { username: w.linkable.username, role: 'user' }),
      'users.update': () => users.update(admin, me, member, { role: 'admin' }),
      'account.changePassword': () => account.changePassword({ id: member, username: added.member.username }, added.oneTimePassword, 'a-long-new-password'),
      'account.resetPassword': () => account.resetPassword(admin, me, member),
      'account.revokeSessions': () => withSessionVersion(() => account.revokeSessions({ id: member, username: added.member.username })),
      'settings.get': () => settings.get(admin),
      'settings.set': () => settings.set(admin, me, 'org', { timeFormat: '12' }),
    }
  }

  beforeEach(async () => {
    w = await startWorld()
    await seed()
  })
  afterEach(() => w.close())

  it('in any result', async () => {
    const all = await calls()
    const exported = Object.entries(modules).flatMap(([name, m]) => Object.entries(m).filter(([, v]) => typeof v === 'function').map(([fn]) => `${name}.${fn}`))
    expect(Object.keys(all).sort()).toEqual(exported.sort())
    for (const [name, call] of Object.entries(all)) {
      const result = await call()
      if (result && typeof result === 'object' && 'ok' in result) expect(result, name).toMatchObject({ ok: true })
      expect(JSON.stringify(result ?? null), name).not.toMatch(SECRETS)
    }
  })
})

describe('isolation matrix: coverage', () => {
  it('has an entry for every exported repository function', () => {
    const exported = Object.entries(modules).flatMap(([name, m]) => Object.entries(m).filter(([, v]) => typeof v === 'function').map(([fn]) => `${name}.${fn}`))
    expect(Object.keys(matrix).sort()).toEqual(exported.sort())
  })
  it('knows every file of the pg layer', () => {
    // A new repository module must be added to `modules` above; helpers are listed here.
    const helpers = ['access.ts', 'context.ts', 'errors.ts', 'grant-store.ts', 'index.ts', 'tx.ts']
    const files = readdirSync(path.resolve(__dirname, '../../lib/portal/pg')).sort()
    expect(files).toEqual([...helpers, ...Object.keys(modules).map((m) => `${m}.ts`)].sort())
  })
})

describe('isolation matrix: organisation A against organisation B', () => {
  beforeEach(async () => {
    w = await startWorld()
    await seed()
  })
  afterEach(() => w.close())

  it.each(Object.keys(matrix))('%s', async (name) => {
    const before = await snapshot()
    await matrix[name]!()
    expect(await snapshot()).toEqual(before)
  })
})

describe('organisation status', () => {
  // Needs a committed change: the platform role suspends, the test restores. Nothing else is committed.
  let platform: Awaited<ReturnType<typeof connect>>
  const status = (value: string) => platform`UPDATE app_orgs SET status = ${value} WHERE slug = 'adars'`
  afterAll(async () => {
    await platform?.end({ timeout: 5 })
  })

  it.each(['suspended', 'archived'])('a %s organisation is NotFound for members and for the director', async (value) => {
    platform ??= await connect('TEST_DATABASE_URL_PLATFORM')
    w = await startWorld()
    try {
      await status(value)
      for (const who of [w.bAdmin, w.director]) {
        await expect(org.requireOrg(who, w.orgB.slug)).rejects.toBeInstanceOf(NotFound)
        const list = await orgs.listAccessible({ id: who.id, username: who.username })
        expect(list.map((x) => x.org.slug)).not.toContain(w.orgB.slug)
      }
    } finally {
      await status('active')
      await w.close()
    }
  })
})
