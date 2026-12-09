import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as datasets from '@/lib/portal/pg/datasets'
import * as integrations from '@/lib/portal/pg/integrations'
import type { OrgCtx } from '@/lib/portal/pg/org'
import { driver, type Target } from '@/lib/integrations/test-connection'
import { readColumnsPostgres } from '@/lib/datasets/introspect'
import { startWorld, type World } from './harness'
import { committedHost } from './hosts-fixture'

// pg-only facts about datasets: what a hostile database row does, the composite foreign key, and ONE real read of a column list.

const HOSTILE = '<img src=x onerror=alert(1)> \'"; DROP TABLE app_datasets; --'
const RELATION = 'reporting.units'

describe('pg datasets', () => {
  let w: World
  let director: OrgCtx
  let boss: { id: string; username: string }
  let admin: OrgCtx
  let builder: OrgCtx
  let removeHost: (() => Promise<void>) | undefined

  beforeEach(async () => {
    vi.stubEnv('INTEGRATION_KEYS', `itest:${randomBytes(32).toString('base64')}`)
    vi.spyOn(driver, 'resolve').mockResolvedValue(['203.0.113.10'])
    removeHost = await committedHost('direct.itest.invalid')
    w = await startWorld()
    director = await w.ctx(w.director)
    boss = { id: w.director.id, username: w.director.username }
    admin = await w.ctx(w.aAdmin)
    builder = await w.ctx(w.aBuilder)
  })
  afterEach(async () => {
    await w.close()
    await removeHost?.()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  const integration = async (ctx = admin, relations = [RELATION]) => {
    const r = await integrations.save(ctx, { id: ctx.userId, username: 'actor' }, {
      name: `Direct ${randomUUID().slice(0, 8)}`, kind: 'postgres', host: 'direct.itest.invalid', port: 5432, database: 'd', relations, sslMode: 'disable', username: 'u', credentials: 'p',
    })
    if (!r.ok) throw new Error(r.error)
    return r.row
  }

  it('the composite foreign key refuses another organisation’s integration, even for a direct portal_app insert', async () => {
    const theirs = await integration(await w.ctx(w.bAdmin, w.orgB.slug))
    // org A's context, B's integration id: org_id is A's (RLS forces it), the pair (A, B's id) exists in no integration
    await expect(w.asOrg(w.orgA.id, (tx) => tx`
      INSERT INTO app_datasets (org_id, integration_id, key, label, relation) VALUES (${w.orgA.id}, ${theirs.id}, 'planted', 'Planted', ${RELATION})`)).rejects.toMatchObject({ code: '23503' })
    // and naming B as org_id is refused by row level security
    await expect(w.asOrg(w.orgA.id, (tx) => tx`
      INSERT INTO app_datasets (org_id, integration_id, key, label, relation) VALUES (${w.orgB.id}, ${theirs.id}, 'planted', 'Planted', ${RELATION})`)).rejects.toMatchObject({ code: '42501' })
  })

  it('hostile labels, relation names and rule values inserted directly are returned as plain text and break nothing', async () => {
    const i = await integration()
    const [row] = await w.asOrg(w.orgA.id, (tx) => tx<{ id: string }[]>`
      INSERT INTO app_datasets (org_id, integration_id, key, label, relation, scope_column, row_rules)
      VALUES (${w.orgA.id}, ${i.id}, 'hostile', ${HOSTILE.slice(0, 120)}, ${HOSTILE}, NULL, ${tx.json([{ column: HOSTILE, op: 'bogus', values: [HOSTILE, 5, null], ci: 'yes', extra: HOSTILE }])})
      RETURNING id`)
    await w.asOrg(w.orgA.id, (tx) => tx`
      INSERT INTO app_dataset_fields (org_id, dataset_id, column_name, label, type, listed) VALUES (${w.orgA.id}, ${row!.id}, 'region', ${HOSTILE.slice(0, 120)}, 'text', true)`)
    const got = await datasets.get(director, row!.id)
    expect(got).toMatchObject({ ok: true, dataset: { label: HOSTILE.slice(0, 120), relation: HOSTILE } })
    expect(JSON.stringify(got)).toContain('DROP TABLE') // text, returned as written
    const list = await datasets.list(director)
    expect(list).toMatchObject({ ok: true })
    // a sync of a stored relation that is not on the allowlist is refused before any connection
    const read = vi.spyOn((await import('@/lib/datasets/introspect')).columnsDriver, 'read')
    expect(await datasets.syncFields(director, boss, row!.id)).toMatchObject({ ok: false, code: 'invalid' })
    expect(read).not.toHaveBeenCalled()
    // the catalogue never shows a dataset with no scope column to a builder; for the director it holds the hostile label as text
    expect(await datasets.catalogueFor(builder, row!.id)).toMatchObject({ ok: false, code: 'not_found' })
    const cat = await datasets.catalogueFor(director, row!.id)
    expect(cat).toMatchObject({ ok: true })
    // the table still exists and is intact
    expect(await w.asOrg(w.orgA.id, (tx) => tx`SELECT count(*)::int AS n FROM app_datasets WHERE id = ${row!.id}`)).toEqual([{ n: 1 }])
  })

  it('the database itself refuses hostile column names, a relation of both kinds, bad roles, too many rules, and listing an unsupported column', async () => {
    const i = await integration()
    const insert = (over: { key?: string; relation?: string | null; named?: string | null; rules?: unknown; hidden?: string[]; scope?: string | null; zone?: string } = {}) => w.asOrg(w.orgA.id, (tx) => tx`
      INSERT INTO app_datasets (org_id, integration_id, key, label, relation, named_query, row_rules, hidden_roles, scope_column, stored_timezone)
      VALUES (${w.orgA.id}, ${i.id}, ${over.key ?? 'k1'}, 'L', ${over.relation === undefined ? RELATION : over.relation}, ${over.named ?? null},
              ${tx.json((over.rules ?? []) as never)}, ${tx.array(over.hidden ?? [], 1009)}, ${over.scope ?? null}, ${over.zone ?? 'UTC'})`)
    // positive control: the same helper accepts a valid row (empty rules, no scope, UTC), so a broken helper cannot make every case refuse
    await expect(insert({ key: 'control' })).resolves.toBeDefined()
    await expect(insert({ key: 'both', named: 'a.b' })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_source_check' })
    await expect(insert({ key: 'neither', relation: null })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_source_check' })
    await expect(insert({ key: 'roles', hidden: ['root'] })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_hidden_roles_check' })
    await expect(insert({ key: 'rules', rules: Array.from({ length: 21 }, () => ({})) })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_row_rules_check' })
    await expect(insert({ key: 'rulesobj', rules: { a: 1 } })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_row_rules_check' })
    await expect(insert({ key: 'scope', scope: 'a"; DROP TABLE x; --' })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_scope_column_check' })
    await expect(insert({ key: 'zone', zone: '' })).rejects.toMatchObject({ code: '23514', constraint_name: 'app_datasets_timezone_check' })
    await insert({ key: 'fine', rules: Array.from({ length: 20 }, () => ({})) })
    const [d] = await w.asOrg(w.orgA.id, (tx) => tx<{ id: string }[]>`SELECT id FROM app_datasets WHERE key = 'fine'`)
    const field = (column: string, type: string, listed: boolean) => w.asOrg(w.orgA.id, (tx) => tx`
      INSERT INTO app_dataset_fields (org_id, dataset_id, column_name, label, type, listed) VALUES (${w.orgA.id}, ${d!.id}, ${column}, 'L', ${type}, ${listed})`)
    await expect(field('a"; DROP TABLE x; --', 'text', false)).rejects.toMatchObject({ code: '23514', constraint_name: 'app_dataset_fields_column_check' })
    await expect(field('blob', 'unsupported', true)).rejects.toMatchObject({ code: '23514', constraint_name: 'app_dataset_fields_listed_check' })
    await expect(field('weird', 'money', false)).rejects.toMatchObject({ code: '23514', constraint_name: 'app_dataset_fields_type_check' })
    await field('blob', 'unsupported', false)
    await field('tags', 'array', true)
  })

  it('rules saved through the repository are stored as a real jsonb array and read back unchanged', async () => {
    const i = await integration()
    const [row] = await w.asOrg(w.orgA.id, (tx) => tx<{ id: string }[]>`
      INSERT INTO app_datasets (org_id, integration_id, key, label, relation) VALUES (${w.orgA.id}, ${i.id}, 'rt', 'RT', ${RELATION}) RETURNING id`)
    for (const c of ['region', 'code']) {
      await w.asOrg(w.orgA.id, (tx) => tx`
        INSERT INTO app_dataset_fields (org_id, dataset_id, column_name, label, type, listed) VALUES (${w.orgA.id}, ${row!.id}, ${c}, ${c}, 'text', true)`)
    }
    const rules = [{ column: 'code', op: 'not_in' as const, values: ['a', 'b'], ci: true }, { column: 'region', op: 'in' as const, values: ['x'], ci: false }]
    const saved = await datasets.update(director, boss, row!.id, { rowRules: rules })
    expect(saved).toMatchObject({ ok: true, dataset: { rowRules: rules } })
    const got = await datasets.get(director, row!.id)
    expect(got).toMatchObject({ ok: true, dataset: { rowRules: rules } })
    const listed = await datasets.list(director)
    expect(listed.ok && listed.datasets.find((d) => d.id === row!.id)?.rowRules).toEqual(rules)
    expect(await w.asOrg(w.orgA.id, (tx) => tx`SELECT jsonb_typeof(row_rules) AS t, jsonb_array_length(row_rules)::int AS n FROM app_datasets WHERE id = ${row!.id}`)).toEqual([{ t: 'array', n: 2 }])
  })

  it('the roles keep exactly what the repository needs: portal_app reads and writes datasets; the platform role has nothing', async () => {
    const rows = await w.asPlatform((tx) => tx<{ ok: boolean }[]>`
      SELECT has_table_privilege(current_user, 'app_datasets', 'SELECT') AS ok UNION ALL SELECT has_table_privilege(current_user, 'app_dataset_fields', 'SELECT')`)
    expect(rows.every((r) => r.ok === false)).toBe(true)
    const app = await w.asOrg(w.orgA.id, (tx) => tx<{ p: string; ok: boolean }[]>`
      SELECT p, has_table_privilege(current_user, t, p) AS ok FROM (VALUES ('app_datasets'), ('app_dataset_fields')) AS x(t), (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS y(p)`)
    expect(app.filter((r) => r.p !== 'TRUNCATE').every((r) => r.ok)).toBe(true)
    expect(app.filter((r) => r.p === 'TRUNCATE').every((r) => !r.ok)).toBe(true)
  })

  it('REAL read of a column list: the connector reads information_schema for one relation and maps the types', async () => {
    const url = new URL(process.env.TEST_DATABASE_URL_APP!)
    const target: Target = {
      host: url.hostname, address: url.hostname === 'localhost' ? '127.0.0.1' : url.hostname, port: Number(url.port || 5432), database: decodeURIComponent(url.pathname.slice(1)), sslMode: 'disable',
      username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    }
    // connected as the app role against portal_test itself, reading the column list of one of the portal's own tables
    const cols = await readColumnsPostgres(target, { schema: 'public', name: 'app_datasets' })
    const byName = Object.fromEntries(cols.map((c) => [c.name, c.type]))
    expect(byName).toMatchObject({ id: 'text', label: 'text', hidden_roles: 'array', row_rules: 'json', created_at: 'timestamp', scope_column: 'text' })
    expect(await readColumnsPostgres(target, { schema: 'public', name: 'no_such_relation' })).toEqual([])
  })
})
