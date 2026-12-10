import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { capabilitiesFor } from '@omnimetrics/types'
import { lookupIn, type FieldDef } from '@/lib/builder/fields'
import { blockIssue, type Block } from '@/lib/builder/model'
import { variableSchemaWith } from '@/lib/builder/settings'
import { mapType, parseRelation, readColumnsPostgres } from '@/lib/datasets/introspect'
import { catalogueOf, planDatasetPatch, planFieldPatches, planSync, type StoredDataset, type StoredField } from '@/lib/datasets/logic'
import { BAD_INPUT, BAD_ZONE, isValidTimeZone } from '@/lib/datasets/model'

// ---- the platform is generic: nothing in lib/datasets may name any particular data source (Jay's ruling, stage 4b)
const FORBIDDEN = ['worldrisk', 'adars', 'folder_name', 'test sheets', 'test_sheets', 'escort', 'transporter', 'fqm', 'steinweg', 'glencore', 'tracking']
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const f = path.join(dir, n); return statSync(f).isDirectory() ? files(f) : [f] })
}
describe('the datasets feature is generic', () => {
  const root = path.resolve(__dirname, '..')
  const dir = path.resolve(root, 'lib/datasets')
  it('names no column, table, folder, client or rule of any particular data source', () => {
    const all = [
      ...files(dir), ...files(path.resolve(root, 'lib/builder')), ...files(path.resolve(root, 'app/api/portal/o/[orgSlug]/datasets')),
      path.resolve(root, 'components/admin/datasets-view.tsx'),
    ]
    expect(all.length).toBeGreaterThanOrEqual(12)
    for (const f of all) {
      const text = readFileSync(f, 'utf8').toLowerCase()
      for (const word of FORBIDDEN) expect(text.includes(word), `${path.relative(root, f)} contains "${word}"`).toBe(false)
    }
  })
  it('the pg layer file is a thin re-export (no logic of its own)', () => {
    const text = readFileSync(path.resolve(__dirname, '../lib/portal/pg/datasets.ts'), 'utf8')
    expect(text).toMatch(/from '@\/lib\/datasets\/pg'/)
    expect(text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length).toBeLessThan(8)
  })
})

describe('capability datasets.manage', () => {
  it('is held by organisation admins and the director; Users never have it', () => {
    expect(capabilitiesFor('admin', false)).toContain('datasets.manage')
    expect(capabilitiesFor('user', false)).not.toContain('datasets.manage')
    for (const role of ['admin', 'user'] as const) expect(capabilitiesFor(role, true), `platform ${role}`).toContain('datasets.manage')
    expect(capabilitiesFor('admin', true).filter((c) => c === 'datasets.manage')).toHaveLength(1)
  })
})

// ---- type mapping and the one query
describe('column types', () => {
  it.each([
    ['text', 'text'], ['character varying', 'text'], ['character', 'text'], ['uuid', 'text'], ['integer', 'number'], ['bigint', 'number'], ['numeric', 'number'], ['double precision', 'number'],
    ['boolean', 'boolean'], ['date', 'date'], ['timestamp with time zone', 'timestamp'], ['timestamp without time zone', 'timestamp'],
    ['json', 'json'], ['jsonb', 'json'], ['ARRAY', 'array'], ['bytea', 'unsupported'], ['USER-DEFINED', 'unsupported'], ['interval', 'unsupported'], ['point', 'unsupported'], ['', 'unsupported'],
  ] as const)('%s is %s', (dataType, expected) => {
    expect(mapType(dataType, dataType === 'uuid' ? 'uuid' : '')).toBe(expected)
  })
  it('a type is never decided by a column name', () => {
    expect(mapType('text', 'amount')).toBe('text')
  })
  it('relations: exact schema.name or name only', () => {
    expect(parseRelation('a.b')).toEqual({ schema: 'a', name: 'b' })
    expect(parseRelation('b')).toEqual({ schema: 'public', name: 'b' })
    expect(parseRelation('A.b')).toEqual({ schema: 'A', name: 'b' }) // case is kept exactly as written
    for (const bad of ['', 'a.b.c', 'a b', 'a;b', '"a".b', 'a.', '.b']) expect(parseRelation(bad), bad).toBeNull()
  })
  it('reads ONLY information_schema.columns, with parameters, in a read-only transaction; no data', async () => {
    const queries: { text: string; params: unknown[] }[] = []
    const fake = {
      begin: async (mode: string, fn: (tx: unknown) => Promise<unknown>) => {
        expect(mode).toBe('read only')
        const tx = (strings: TemplateStringsArray, ...params: unknown[]) => { queries.push({ text: strings.join('?'), params }); return Promise.resolve([{ column_name: 'a', data_type: 'text', udt_name: 'text' }, { column_name: 'b', data_type: 'ARRAY', udt_name: '_int4' }]) }
        return fn(tx)
      },
      end: async () => {},
    }
    const open = vi.fn(() => fake)
    const cols = await readColumnsPostgres({ host: '203.0.113.10', port: 5432, database: 'x', username: 'u', password: 'p', sslMode: 'disable' } as never, { schema: 'reporting', name: 'units' }, open as never)
    expect(cols).toEqual([{ name: 'a', type: 'text' }, { name: 'b', type: 'array' }])
    expect(queries).toHaveLength(1)
    expect(queries[0]!.text).toMatch(/information_schema\.columns/)
    expect(queries[0]!.text).not.toMatch(/\bFROM\s+(?!information_schema)/i)
    expect(queries[0]!.params).toEqual(expect.arrayContaining(['reporting', 'units']))
    expect(open).toHaveBeenCalledTimes(1)
  })
})

// ---- dataset patch, time zones, sync
const f = (column: string, type: StoredField['type'], over: Partial<StoredField> = {}): StoredField => ({ column, label: column, type, aggregatable: false, position: 0, hiddenRoles: [], listed: true, sourceType: type, missing: false, ...over })
const ds = (over: Partial<StoredDataset> = {}): StoredDataset => ({ id: 'd', key: 'k', label: 'K', integrationId: 'i', relation: 'a.b', namedQuery: null, hiddenRoles: [], storedTimezone: 'UTC', ...over })
const FIELDS = [f('t1', 'text'), f('t2', 'text'), f('n', 'number'), f('j', 'json'), f('a', 'array'), f('off', 'text', { listed: false }), f('gone', 'text', { missing: true }), f('moved', 'text', { sourceType: 'number' })]

describe('dataset patch', () => {
  it('a patch is label, hiddenRoles and storedTimezone only, validated, and names what changed', () => {
    expect(planDatasetPatch(ds(), { label: 'New', hiddenRoles: ['user'], storedTimezone: 'Europe/London' })).toMatchObject({ ok: true, changed: ['label', 'hiddenRoles', 'storedTimezone'] })
    expect(planDatasetPatch(ds(), { storedTimezone: 'Nowhere/Land' })).toEqual({ ok: false, error: BAD_ZONE })
    expect(planDatasetPatch(ds(), { storedTimezone: '' })).toEqual({ ok: false, error: BAD_ZONE })
    expect(planDatasetPatch(ds(), { label: '   ' })).toEqual({ ok: false, error: BAD_INPUT })
    // rules and scope no longer exist: any such key is refused (strict schema)
    for (const key of ['scopeColumn', 'rowRules']) expect(planDatasetPatch(ds(), { [key]: key === 'rowRules' ? [] : null }), key).toEqual({ ok: false, error: BAD_INPUT })
  })
  it('time zones: IANA names and UTC only', () => {
    for (const z of ['UTC', 'Africa/Johannesburg', 'Europe/London', 'America/New_York']) expect(isValidTimeZone(z), z).toBe(true)
    for (const z of ['utc', 'GMT+2', 'Mars/Olympus', '', ' UTC', 'x'.repeat(65)]) expect(isValidTimeZone(z), z).toBe(false)
  })
  it('listing never defaults by column name, and a changed column is not accepted silently', () => {
    const plan = planSync([], [{ name: 'country', type: 'text' }, { name: 'amount', type: 'number' }, { name: 'bad name', type: 'text' }])
    expect(plan.summary).toEqual({ added: 2, missing: 0, changed: 0, skipped: 1 })
    expect(plan.fields.every((x) => !x.listed && !x.aggregatable && x.hiddenRoles.length === 0)).toBe(true)
    const again = planSync(plan.fields.map((x) => ({ ...x, listed: true })), [{ name: 'country', type: 'number' }, { name: 'amount', type: 'number' }])
    expect(again.fields.find((x) => x.column === 'country')).toMatchObject({ type: 'text', sourceType: 'number', listed: true })
    expect(again.summary.changed).toBe(1)
    expect(planFieldPatches(FIELDS, [{ column: 'gone', listed: true }])).toMatchObject({ ok: false })
  })
})

// ---- catalogue
describe('catalogue: hidden means gone', () => {
  const src = { active: true, allowlist: ['a.b'] }
  const fields = [f('region', 'text'), f('code', 'text', { hiddenRoles: ['user'] }), f('amount', 'number', { aggregatable: true }), f('j', 'json'), f('moved', 'text', { sourceType: 'number' }), f('off', 'text', { listed: false })]
  const scoped = ds()
  const ids = (role: 'admin' | 'user', isPlatform = false, d = scoped) => catalogueOf(d, fields, { role, isPlatform }, src)?.fields.map((x) => x.id)
  it('lists only listed, healthy, usable fields the role may see', () => {
    expect(ids('admin')).toEqual(expect.arrayContaining(['region', 'code', 'amount']))
    expect(ids('admin')).toHaveLength(3)
    expect(ids('user')).toEqual(expect.arrayContaining(['region', 'amount']))
    expect(ids('user')).toHaveLength(2)
    expect(ids('user', true)).toHaveLength(3) // the director is never hidden from
  })
  it('a dataset is visible to a role unless hiddenRoles hides it; the director is never hidden from', () => {
    const hiddenFromUsers = ds({ hiddenRoles: ['user'] })
    expect(ids('user', false, hiddenFromUsers)).toBeUndefined()
    expect(ids('admin', false, hiddenFromUsers)).toBeDefined()
    expect(ids('user', true, hiddenFromUsers)).toBeDefined()
    const hiddenFromAdmins = ds({ hiddenRoles: ['admin'] })
    expect(ids('admin', false, hiddenFromAdmins)).toBeUndefined()
    expect(ids('user', false, hiddenFromAdmins)).toBeDefined()
    const hiddenFromBoth = ds({ hiddenRoles: ['admin', 'user'] })
    expect(ids('admin', false, hiddenFromBoth)).toBeUndefined()
    expect(ids('user', false, hiddenFromBoth)).toBeUndefined()
    expect(ids('admin', true, hiddenFromBoth)).toBeDefined() // the developer only
    expect(ids('user')).toBeDefined() // no scope column is needed to be visible
  })
  it('a hidden field, an unlisted field and a field that does not exist give the SAME answer in every position', () => {
    const lookup = lookupIn(catalogueOf(scoped, fields, { role: 'user', isPlatform: false }, src)!.fields as FieldDef[])
    const blocks = (field: string): Block[] => [
      { id: 'f', kind: 'filter', field, op: 'eq', value: 'x' } as Block,
      { id: 'g', kind: 'groupBy', field } as Block,
      { id: 'm', kind: 'measure', fn: 'sum', field } as Block,
    ]
    const answers = (field: string) => blocks(field).map((b) => blockIssue(b, blocks(field), lookup))
    const missing = answers('does_not_exist')
    expect(missing.every((x) => x === 'Pick a field')).toBe(true)
    for (const hidden of ['code', 'off', 'j', 'moved']) expect(answers(hidden), hidden).toEqual(missing)
    expect(answers('region')[1]).toBeNull()
  })
  it('a source without the relation, and a disabled source, both give no catalogue (even for the director)', () => {
    const who = { role: 'admin' as const, isPlatform: true }
    expect(catalogueOf(scoped, fields, who, { active: true, allowlist: ['other.table'] })).toBeNull()
    expect(catalogueOf(scoped, fields, who, { active: false, allowlist: ['a.b'] })).toBeNull()
    expect(catalogueOf(scoped, fields, who, src)).not.toBeNull()
  })
  it('a dropdown variable must name its dataset when the catalogue is in use', () => {
    const lookup = lookupIn(catalogueOf(scoped, fields, { role: 'user', isPlatform: false }, src)!.fields as FieldDef[])
    const base = { name: 'pick', label: 'Pick', type: 'dropdown', field: 'region' }
    expect(variableSchemaWith(lookup, true).safeParse(base).success).toBe(false)
    expect(variableSchemaWith(lookup, true).safeParse({ ...base, dataset: 'k' }).success).toBe(true)
    expect(variableSchemaWith(lookup, true).safeParse({ ...base, dataset: 'k', field: 'code2' }).success).toBe(false)
  })
})
