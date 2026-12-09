import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { capabilitiesFor } from '@omnimetrics/types'
import { lookupIn, type FieldDef } from '@/lib/builder/fields'
import { blockIssue, type Block } from '@/lib/builder/model'
import { variableSchemaWith } from '@/lib/builder/settings'
import { mapType, parseRelation, readColumnsPostgres } from '@/lib/datasets/introspect'
import { catalogueOf, checkRules, planDatasetPatch, planFieldPatches, planSync, runnableFor, type StoredDataset, type StoredField } from '@/lib/datasets/logic'
import { BAD_COLUMN, BAD_RULES, BAD_ZONE, MAX_RULES, MAX_RULE_VALUES, RowRulesSchema, isValidTimeZone } from '@/lib/datasets/model'

// ---- the platform is generic: nothing in lib/datasets may name any particular data source (Jay's ruling, stage 4b)
const FORBIDDEN = ['worldrisk', 'adars', 'folder_name', 'test sheets', 'test_sheets', 'escort', 'transporter', 'fqm', 'steinweg', 'glencore', 'tracking']
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const f = path.join(dir, n); return statSync(f).isDirectory() ? files(f) : [f] })
}
describe('lib/datasets is generic', () => {
  const dir = path.resolve(__dirname, '../lib/datasets')
  it('names no column, table, folder, client or rule of any particular data source', () => {
    const all = files(dir)
    expect(all.length).toBeGreaterThanOrEqual(5)
    for (const f of all) {
      const text = readFileSync(f, 'utf8').toLowerCase()
      for (const word of FORBIDDEN) expect(text.includes(word), `${path.relative(dir, f)} contains "${word}"`).toBe(false)
    }
  })
  it('the pg layer file is a thin re-export (no logic of its own)', () => {
    const text = readFileSync(path.resolve(__dirname, '../lib/portal/pg/datasets.ts'), 'utf8')
    expect(text).toMatch(/from '@\/lib\/datasets\/pg'/)
    expect(text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).length).toBeLessThan(8)
  })
})

describe('capability datasets.manage', () => {
  it('is held by the director only', () => {
    for (const role of ['admin', 'builder', 'viewer'] as const) expect(capabilitiesFor(role, false), role).not.toContain('datasets.manage')
    for (const role of ['admin', 'builder', 'viewer'] as const) expect(capabilitiesFor(role, true), `platform ${role}`).toContain('datasets.manage')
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

// ---- rules
const f = (column: string, type: StoredField['type'], over: Partial<StoredField> = {}): StoredField => ({ column, label: column, type, aggregatable: false, position: 0, hiddenRoles: [], listed: true, sourceType: type, missing: false, ...over })
const ds = (over: Partial<StoredDataset> = {}): StoredDataset => ({ id: 'd', key: 'k', label: 'K', integrationId: 'i', relation: 'a.b', namedQuery: null, hiddenRoles: [], scopeColumn: null, rowRules: [], storedTimezone: 'UTC', ...over })
const FIELDS = [f('t1', 'text'), f('t2', 'text'), f('n', 'number'), f('j', 'json'), f('a', 'array'), f('off', 'text', { listed: false }), f('gone', 'text', { missing: true }), f('moved', 'text', { sourceType: 'number' })]
const rule = (column: string) => ({ column, op: 'in' as const, values: ['v'], ci: false })

describe('row rules', () => {
  it('only listed, healthy text columns are accepted', () => {
    expect(checkRules('t1', [rule('t2')], FIELDS)).toBeNull()
    for (const c of ['n', 'j', 'a', 'off', 'gone', 'moved', 'nope', '__proto__']) {
      expect(checkRules(null, [rule(c)], FIELDS), c).toBe(BAD_COLUMN)
      expect(checkRules(c, [], FIELDS), c).toBe(BAD_COLUMN)
    }
  })
  it('the shape: at most 20 rules, 200 values, 1..200 characters, in/not_in, nothing else', () => {
    const r = (x: unknown) => RowRulesSchema.safeParse(x).success
    expect(r(Array.from({ length: MAX_RULES }, () => rule('t1')))).toBe(true)
    expect(r(Array.from({ length: MAX_RULES + 1 }, () => rule('t1')))).toBe(false)
    expect(r([{ ...rule('t1'), values: Array.from({ length: MAX_RULE_VALUES }, (_, i) => `v${i}`) }])).toBe(true)
    expect(r([{ ...rule('t1'), values: Array.from({ length: MAX_RULE_VALUES + 1 }, (_, i) => `v${i}`) }])).toBe(false)
    expect(r([{ ...rule('t1'), values: ['x'.repeat(200)] }])).toBe(true)
    expect(r([{ ...rule('t1'), values: ['x'.repeat(201)] }])).toBe(false)
    expect(r([{ ...rule('t1'), values: ['  '] }])).toBe(false)
    expect(r([{ ...rule('t1'), values: [] }])).toBe(false)
    expect(r([{ ...rule('t1'), op: 'like' }])).toBe(false)
    expect(r([{ ...rule('t1'), sql: '1=1' }])).toBe(false)
    expect(r([{ ...rule('t1'), values: [1] }])).toBe(false)
    expect(RowRulesSchema.parse([{ ...rule('t1'), values: ['  a  '] }])[0]!.values).toEqual(['a'])
  })
  it('a patch is validated against the dataset’s own listed fields, and names what changed', () => {
    const ok = planDatasetPatch(ds(), FIELDS, { scopeColumn: 't1', rowRules: [rule('t2')], storedTimezone: 'Europe/London' })
    expect(ok).toMatchObject({ ok: true, changed: ['scopeColumn', 'rowRules', 'storedTimezone'] })
    expect(planDatasetPatch(ds(), FIELDS, { rowRules: [rule('n')] })).toEqual({ ok: false, error: BAD_COLUMN })
    expect(planDatasetPatch(ds(), FIELDS, { rowRules: Array.from({ length: 21 }, () => rule('t1')) })).toEqual({ ok: false, error: BAD_RULES })
    expect(planDatasetPatch(ds(), FIELDS, { storedTimezone: 'Nowhere/Land' })).toEqual({ ok: false, error: BAD_ZONE })
    // a label change does not re-validate old rules (the stored ones may name a column that has since changed)
    expect(planDatasetPatch(ds({ rowRules: [rule('moved')] }), FIELDS, { label: 'New' })).toMatchObject({ ok: true, changed: ['label'] })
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
    expect(planFieldPatches(ds(), FIELDS, [{ column: 'gone', listed: true }])).toMatchObject({ ok: false })
  })
})

// ---- catalogue
describe('catalogue: hidden means gone', () => {
  const fields = [f('region', 'text'), f('code', 'text', { hiddenRoles: ['viewer'] }), f('amount', 'number', { aggregatable: true }), f('j', 'json'), f('moved', 'text', { sourceType: 'number' }), f('off', 'text', { listed: false })]
  const scoped = ds({ scopeColumn: 'region' })
  const ids = (role: 'admin' | 'builder' | 'viewer', isPlatform = false, d = scoped) => catalogueOf(d, fields, { role, isPlatform })?.fields.map((x) => x.id)
  it('lists only listed, healthy, usable fields the role may see', () => {
    expect(ids('builder')).toEqual(expect.arrayContaining(['region', 'code', 'amount']))
    expect(ids('builder')).toHaveLength(3)
    expect(ids('viewer')).toEqual(expect.arrayContaining(['region', 'amount']))
    expect(ids('viewer')).toHaveLength(2)
    expect(ids('viewer', true)).toHaveLength(3) // the director is never hidden from
  })
  it('a dataset without a scope column is for admins and the director only', () => {
    const open = ds()
    expect(runnableFor(open, { role: 'builder', isPlatform: false })).toBe(false)
    expect(runnableFor(open, { role: 'admin', isPlatform: false })).toBe(true)
    expect(ids('builder', false, open)).toBeUndefined()
    expect(ids('admin', false, open)).toBeDefined()
  })
  it('a hidden field, an unlisted field and a field that does not exist give the SAME answer in every position', () => {
    const lookup = lookupIn(catalogueOf(scoped, fields, { role: 'viewer', isPlatform: false })!.fields as FieldDef[])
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
  it('a dropdown variable must name its dataset when the catalogue is in use', () => {
    const lookup = lookupIn(catalogueOf(scoped, fields, { role: 'builder', isPlatform: false })!.fields as FieldDef[])
    const base = { name: 'pick', label: 'Pick', type: 'dropdown', field: 'region' }
    expect(variableSchemaWith(lookup, true).safeParse(base).success).toBe(false)
    expect(variableSchemaWith(lookup, true).safeParse({ ...base, dataset: 'k' }).success).toBe(true)
    expect(variableSchemaWith(lookup, true).safeParse({ ...base, dataset: 'k', field: 'code2' }).success).toBe(false)
  })
})
