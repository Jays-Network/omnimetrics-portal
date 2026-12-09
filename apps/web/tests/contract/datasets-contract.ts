import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrgAccess } from '@omnimetrics/types'
import { CONNECTION_FAILURE } from '@/lib/admin/integration-messages'
import type { IntegrationInput } from '@/lib/admin/types'
import {
  BAD_COLUMN, BAD_RULES, BAD_ZONE, CANNOT_LIST_MISSING, CANNOT_LIST_UNSUPPORTED, KEY_TAKEN, NAMED_QUERY_UNAVAILABLE, NOT_AGGREGATABLE, RELATION_NOT_ALLOWED, SYNC_READ_FAILED, UNKNOWN_COLUMN, USED_BY_RULE,
  type DatasetRow, type SourceColumn,
} from '@/lib/datasets/model'
import type { Portal } from '@/lib/portal'

// Datasets: the same assertions for the mock and for pgPortal. Nothing here names a source: the relation, the columns and
// every value are made up. The source is a table the test fills (`source`): the world connects it to its own connector.

export interface DatasetsWorld {
  portal: Portal
  /** Organisation A: the director (holds datasets.manage), an org admin who does not, a builder and a viewer. */
  director: OrgAccess
  orgAdmin: OrgAccess
  builder: OrgAccess
  viewer: OrgAccess
  /** Organisation B: its admin and the director standing in it. */
  otherAdmin: OrgAccess
  otherDirector: OrgAccess
  actor: { id: string; username: string }
  directorActor: { id: string; username: string }
  host: string
  /** What the "source" reports for a relation, written as `schema.name`. */
  source: { set(relation: string, columns: SourceColumn[]): void }
}

export const RELATION = 'reporting.units'
const SECOND = 'reporting.visits'
export const COLUMNS: SourceColumn[] = [
  { name: 'region', type: 'text' },
  { name: 'code', type: 'text' },
  { name: 'amount', type: 'number' },
  { name: 'seen_on', type: 'date' },
  { name: 'payload', type: 'json' },
  { name: 'tags', type: 'array' },
  { name: 'blob', type: 'unsupported' },
  { name: 'bad name', type: 'text' }, // cannot be a field: skipped
]
const PASSWORD = 'datasets-SENTINEL-password-77cd'
const HOSTILE_LABEL = '<img src=x onerror=alert(1)> \'; DROP TABLE app_datasets; --'
const HOSTILE_VALUES = ["'; DROP TABLE app_datasets; --", '<script>alert(1)</script>', '__proto__', '${process.env.HOME}', '  padded  ']

export function datasetsContract(label: string, setup: () => Promise<DatasetsWorld>, teardown: () => Promise<void>): void {
  describe(`datasets contract (${label})`, () => {
    let w: DatasetsWorld
    beforeEach(async () => { w = await setup() })
    afterEach(teardown)

    const p = () => w.portal.datasets
    const integrationInput = (over: Partial<IntegrationInput> = {}): IntegrationInput => ({
      name: 'Datasets source', kind: 'postgres', host: w.host, port: 5432, database: 'datasets_db', relations: [RELATION, SECOND], sslMode: 'disable', username: 'ds_user', credentials: PASSWORD, ...over,
    })
    const integration = async (over: Partial<IntegrationInput> = {}, ctx = w.orgAdmin) => {
      const r = await w.portal.integrations.save(ctx, w.actor, integrationInput(over))
      if (!r.ok) throw new Error(`integration: ${r.error}`)
      return r.row
    }
    const must = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
      if (!r.ok) throw new Error(JSON.stringify(r))
      return r as Extract<T, { ok: true }>
    }
    /** An integration, a dataset over RELATION and a first sync (columns proposed, none listed). */
    const synced = async (over: { key?: string; label?: string; relation?: string } = {}): Promise<DatasetRow> => {
      const i = await integration()
      w.source.set(RELATION, COLUMNS)
      const made = must(await p().create(w.director, w.directorActor, { key: over.key ?? 'units', label: over.label ?? 'Units', integrationId: i.id, relation: over.relation ?? RELATION }))
      return must(await p().syncFields(w.director, w.directorActor, made.dataset.id)).dataset
    }
    const list = async (ds: DatasetRow, columns: string[]) => must(await p().updateFields(w.director, w.directorActor, ds.id, columns.map((column) => ({ column, listed: true })))).dataset
    const field = (ds: DatasetRow, column: string) => ds.fields.find((f) => f.column === column)!
    const get = async (id: string) => must(await p().get(w.director, id)).dataset
    const auditOf = async (id: string) => {
      const a = must(await w.portal.integrations.audit(w.orgAdmin))
      return a.entries.filter((e) => e.targetType === 'dataset' && e.targetId === id)
    }

    it('only the director manages datasets: everyone else gets not_found from every manage function', async () => {
      const ds = await synced()
      const i = await integration({ name: 'Another' })
      for (const ctx of [w.builder, w.viewer, w.orgAdmin]) {
        const results = [
          await p().list(ctx), await p().get(ctx, ds.id), await p().create(ctx, w.actor, { key: 'nope', label: 'Nope', integrationId: i.id, relation: RELATION }),
          await p().update(ctx, w.actor, ds.id, { label: 'Hacked' }), await p().remove(ctx, w.actor, ds.id), await p().updateFields(ctx, w.actor, ds.id, [{ column: 'region', listed: true }]),
          await p().syncFields(ctx, w.actor, ds.id),
        ]
        for (const r of results) expect(r, ctx.role).toMatchObject({ ok: false, code: 'not_found' })
      }
      expect(await get(ds.id)).toMatchObject({ label: 'Units' })
      expect(must(await p().list(w.director)).datasets).toHaveLength(1)
    })

    it('creates from an allowlisted relation, with nothing listed and the defaults of a new dataset', async () => {
      const i = await integration()
      const made = must(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION, hiddenRoles: ['viewer'] })).dataset
      expect(made).toMatchObject({
        key: 'units', label: 'Units', integrationId: i.id, integrationName: 'Datasets source', relation: RELATION, namedQuery: null, hiddenRoles: ['viewer'],
        scopeColumn: null, rowRules: [], storedTimezone: 'UTC', sourceChanged: false, syncedAt: null, fields: [],
      })
      expect(must(await p().get(w.director, made.id)).dataset).toEqual(made)
    })

    it('refuses a relation that is not on the connection list exactly as written, and named queries', async () => {
      const i = await integration()
      const create = (over: object) => p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION, ...over } as never)
      for (const relation of ['Reporting.Units', 'units', 'reporting', 'public.reporting.units', 'reporting.units ', 'reporting.other', "reporting.units'; --"]) {
        expect(await create({ relation }), relation).toMatchObject({ ok: false, code: 'invalid', error: RELATION_NOT_ALLOWED })
      }
      expect(await create({ relation: undefined })).toMatchObject({ ok: false, code: 'invalid' })
      expect(await create({ relation: undefined, namedQuery: 'some.query' })).toMatchObject({ ok: false, code: 'invalid', error: NAMED_QUERY_UNAVAILABLE })
      expect(await create({ namedQuery: 'some.query' })).toMatchObject({ ok: false, code: 'invalid', error: NAMED_QUERY_UNAVAILABLE })
      expect(await create({ key: 'Bad Key' })).toMatchObject({ ok: false, code: 'invalid' })
      expect(await create({ label: '   ' })).toMatchObject({ ok: false, code: 'invalid' })
      expect(must(await p().list(w.director)).datasets).toEqual([])
    })

    it('keys are unique, and the relation must be allowlisted on THIS organisation’s integration', async () => {
      const i = await integration()
      must(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION }))
      expect(await p().create(w.director, w.directorActor, { key: 'units', label: 'Again', integrationId: i.id, relation: SECOND })).toMatchObject({ ok: false, code: 'invalid', error: KEY_TAKEN })
      // another organisation's integration looks like none
      const theirs = await integration({ name: 'Their source' }, w.otherAdmin)
      expect(await p().create(w.director, w.directorActor, { key: 'theirs', label: 'Theirs', integrationId: theirs.id, relation: RELATION })).toMatchObject({ ok: false, code: 'not_found' })
      expect(await p().create(w.director, w.directorActor, { key: 'theirs', label: 'Theirs', integrationId: 'no-such-integration', relation: RELATION })).toMatchObject({ ok: false, code: 'not_found' })
    })

    it('sync proposes every column NOT listed, named by itself, with the mapped type; unusable names are skipped', async () => {
      const ds = await synced()
      expect(ds.fields.map((f) => f.column).sort()).toEqual(['amount', 'blob', 'code', 'payload', 'region', 'seen_on', 'tags'])
      for (const f of ds.fields) expect(f, f.column).toMatchObject({ label: f.column, listed: false, aggregatable: false, hiddenRoles: [], status: 'ok', sourceType: f.type })
      expect(Object.fromEntries(ds.fields.map((f) => [f.column, f.type]))).toEqual({ region: 'text', code: 'text', amount: 'number', seen_on: 'date', payload: 'json', tags: 'array', blob: 'unsupported' })
      expect(ds.syncedAt).toBeTruthy()
      expect(ds.sourceChanged).toBe(false)
      const again = must(await p().syncFields(w.director, w.directorActor, ds.id))
      expect(again.summary).toEqual({ added: 0, missing: 0, changed: 0, skipped: 1 })
    })

    it('sync keeps the director’s choices; an unlisted column follows the source, a listed one does not until accepted', async () => {
      let ds = await synced()
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [
        { column: 'region', listed: true, label: 'Region', hiddenRoles: ['viewer'], position: 3 }, { column: 'amount', listed: true, aggregatable: true, label: 'Amount' }, { column: 'code', label: 'Code (kept)' },
      ])).dataset
      w.source.set(RELATION, [
        { name: 'region', type: 'number' }, // listed, now a number
        { name: 'amount', type: 'text' }, // listed, now text
        { name: 'code', type: 'date' }, // not listed: follows
        { name: 'brand_new', type: 'text' },
      ])
      const r = must(await p().syncFields(w.director, w.directorActor, ds.id))
      expect(r.summary).toEqual({ added: 1, missing: 4, changed: 2, skipped: 0 })
      ds = r.dataset
      expect(field(ds, 'region')).toMatchObject({ label: 'Region', listed: true, type: 'text', sourceType: 'number', status: 'changed', hiddenRoles: ['viewer'], position: 3 })
      expect(field(ds, 'amount')).toMatchObject({ label: 'Amount', listed: true, type: 'number', aggregatable: true, sourceType: 'text', status: 'changed' })
      expect(field(ds, 'code')).toMatchObject({ label: 'Code (kept)', listed: false, type: 'date', sourceType: 'date', status: 'ok' })
      expect(field(ds, 'brand_new')).toMatchObject({ listed: false, label: 'brand_new', status: 'ok' })
      for (const gone of ['seen_on', 'payload', 'tags', 'blob']) expect(field(ds, gone).status, gone).toBe('missing')
      expect(ds.sourceChanged).toBe(true)
      // accepting the new type is listing again; the aggregate flag cannot survive a non-number
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'amount', listed: true }])).dataset
      expect(field(ds, 'amount')).toMatchObject({ type: 'text', aggregatable: false, status: 'ok' })
      expect(ds.sourceChanged).toBe(true) // region is still changed
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', listed: false }])).dataset
      expect(ds.sourceChanged).toBe(false) // an unlisted column no longer matters
    })

    it('a column that came back is fine again', async () => {
      let ds = await list(await synced(), ['region'])
      w.source.set(RELATION, [{ name: 'code', type: 'text' }])
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      expect(field(ds, 'region').status).toBe('missing')
      expect(ds.sourceChanged).toBe(true)
      w.source.set(RELATION, COLUMNS)
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      expect(field(ds, 'region')).toMatchObject({ status: 'ok', listed: true })
      expect(ds.sourceChanged).toBe(false)
    })

    it('field edits: list, name, sum, who sees, order; unsupported, missing and non-number are refused', async () => {
      let ds = await synced()
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [
        { column: 'region', listed: true, label: 'Area', position: 9, hiddenRoles: ['builder', 'viewer', 'viewer'] }, { column: 'amount', listed: true, aggregatable: true },
        { column: 'payload', listed: true }, { column: 'tags', listed: true },
      ])).dataset
      expect(field(ds, 'region')).toMatchObject({ label: 'Area', position: 9, listed: true, hiddenRoles: expect.arrayContaining(['builder', 'viewer']) })
      expect(field(ds, 'region').hiddenRoles).toHaveLength(2)
      expect(field(ds, 'amount')).toMatchObject({ aggregatable: true, listed: true })
      expect(field(ds, 'payload')).toMatchObject({ listed: true, type: 'json' }) // display only: listing is allowed
      expect(field(ds, 'tags')).toMatchObject({ listed: true, type: 'array' })
      const refused = async (patches: object[], error: string) => {
        const before = await get(ds.id)
        expect(await p().updateFields(w.director, w.directorActor, ds.id, patches as never)).toMatchObject({ ok: false, code: 'invalid', error })
        expect(await get(ds.id)).toEqual(before) // the whole batch is refused
      }
      await refused([{ column: 'blob', listed: true }], CANNOT_LIST_UNSUPPORTED)
      await refused([{ column: 'code', label: 'Fine' }, { column: 'blob', listed: true }], CANNOT_LIST_UNSUPPORTED)
      await refused([{ column: 'region', aggregatable: true }], NOT_AGGREGATABLE)
      await refused([{ column: 'code', listed: true, aggregatable: true }], NOT_AGGREGATABLE)
      await refused([{ column: 'nope', label: 'x' }], UNKNOWN_COLUMN)
      await refused([{ column: '__proto__', label: 'x' }], UNKNOWN_COLUMN)
      await refused([{ column: 'region', label: '   ' }], expect.stringMatching(/./) as never)
      w.source.set(RELATION, [{ name: 'region', type: 'text' }])
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      await refused([{ column: 'code', listed: true }], CANNOT_LIST_MISSING)
      // unlisting clears the sum flag
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'amount', listed: false }])).dataset
      expect(field(ds, 'amount')).toMatchObject({ listed: false, aggregatable: false })
    })

    it('rules are validated on save: only LISTED TEXT columns of this dataset, in the numbers allowed; one generic error', async () => {
      const ds = await list(await synced(), ['region', 'code', 'amount', 'payload', 'tags'])
      const ok = must(await p().update(w.director, w.directorActor, ds.id, {
        scopeColumn: 'region', storedTimezone: 'Africa/Johannesburg',
        rowRules: [{ column: 'code', op: 'not_in', values: [' a ', 'b'], ci: true }, { column: 'region', op: 'in', values: ['x'], ci: false }],
      })).dataset
      expect(ok).toMatchObject({ scopeColumn: 'region', storedTimezone: 'Africa/Johannesburg', rowRules: [{ column: 'code', op: 'not_in', values: ['a', 'b'], ci: true }, { column: 'region', op: 'in', values: ['x'], ci: false }] })
      const before = await get(ds.id)
      const bad = async (patch: object, error: string) => {
        expect(await p().update(w.director, w.directorActor, ds.id, patch as never), JSON.stringify(patch).slice(0, 80)).toMatchObject({ ok: false, code: 'invalid', error })
        expect(await get(ds.id)).toEqual(before)
      }
      const rule = (column: string) => ({ column, op: 'in' as const, values: ['v'], ci: false })
      // unknown, unlisted, number, json, array, unsupported, hostile names: all the same answer
      for (const column of ['nope', 'seen_on', 'amount', 'payload', 'tags', 'blob', '__proto__', 'a"; DROP TABLE x; --', '']) {
        await bad({ rowRules: [rule(column)] }, column === '' || column.includes('"') ? BAD_RULES : BAD_COLUMN)
        if (column !== '' && !column.includes('"')) await bad({ scopeColumn: column }, BAD_COLUMN)
      }
      await bad({ scopeColumn: 'a"b' }, BAD_COLUMN)
      await bad({ rowRules: Array.from({ length: 21 }, () => rule('code')) }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), values: Array.from({ length: 201 }, (_, i) => `v${i}`) }] }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), values: [] }] }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), values: ['   '] }] }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), values: ['x'.repeat(201)] }] }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), op: 'equals' }] }, BAD_RULES)
      await bad({ rowRules: [{ ...rule('code'), sql: 'true' }] }, BAD_RULES) // no SQL text, or any other key, is accepted
      await bad({ rowRules: [{ ...rule('code'), ci: 'yes' }] }, BAD_RULES)
      await bad({ storedTimezone: 'Mars/Olympus' }, BAD_ZONE)
      await bad({ storedTimezone: 'utc' }, BAD_ZONE)
      await bad({ storedTimezone: '' }, BAD_ZONE)
      await bad({ storedTimezone: 'x'.repeat(65) }, BAD_ZONE)
      // the limits themselves are fine
      const edge = must(await p().update(w.director, w.directorActor, ds.id, {
        rowRules: Array.from({ length: 20 }, () => ({ ...rule('code'), values: Array.from({ length: 200 }, (_, i) => `v${i}`.padEnd(200, 'x')) })), storedTimezone: 'UTC', scopeColumn: null,
      })).dataset
      expect(edge.rowRules).toHaveLength(20)
      expect(edge.scopeColumn).toBeNull()
    })

    it('rules and values are only ever data: hostile text is stored and returned as it was written', async () => {
      const ds = await list(await synced({ label: HOSTILE_LABEL }), ['region'])
      expect(ds.label).toBe(HOSTILE_LABEL)
      const set = must(await p().update(w.director, w.directorActor, ds.id, { rowRules: [{ column: 'region', op: 'not_in', values: HOSTILE_VALUES, ci: false }] })).dataset
      expect(set.rowRules[0]!.values).toEqual(HOSTILE_VALUES.map((v) => v.trim()))
      expect(await get(ds.id)).toEqual(set)
      expect(must(await p().list(w.director)).datasets).toEqual([set])
      // the one list stays intact afterwards (nothing was executed)
      expect(must(await p().list(w.director)).datasets).toHaveLength(1)
      // a hostile label also on a field
      const named = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', label: HOSTILE_LABEL.slice(0, 120) }])).dataset
      expect(field(named, 'region').label).toBe(HOSTILE_LABEL.slice(0, 120))
    })

    it('only a listed text column can be unlisted when no rule uses it; a rule column cannot be unlisted or become a non-text type', async () => {
      let ds = await list(await synced(), ['region', 'code'])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { scopeColumn: 'region', rowRules: [{ column: 'code', op: 'in', values: ['a'], ci: false }] })).dataset
      expect(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', listed: false }])).toMatchObject({ ok: false, error: USED_BY_RULE })
      expect(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'code', listed: false }])).toMatchObject({ ok: false, error: USED_BY_RULE })
      // the source changes the type of the rule's column: it is "source changed" and cannot be accepted while a rule uses it
      w.source.set(RELATION, COLUMNS.map((c) => (c.name === 'code' ? { name: 'code', type: 'number' as const } : c)))
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      expect(ds.sourceChanged).toBe(true)
      expect(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'code', listed: true }])).toMatchObject({ ok: false, error: USED_BY_RULE })
      // while the source is changed, new rules cannot name the changed column, but a rename still works
      expect(await p().update(w.director, w.directorActor, ds.id, { rowRules: [{ column: 'code', op: 'in', values: ['b'], ci: false }] })).toMatchObject({ ok: false, error: BAD_COLUMN })
      expect(await p().update(w.director, w.directorActor, ds.id, { label: 'Renamed' })).toMatchObject({ ok: true, dataset: { label: 'Renamed' } })
      // clear the rule, then it can be accepted
      ds = must(await p().update(w.director, w.directorActor, ds.id, { rowRules: [] })).dataset
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'code', listed: true }])).dataset
      expect(field(ds, 'code')).toMatchObject({ type: 'number', status: 'ok' })
    })

    it('the catalogue holds only listed, visible, usable fields of the caller’s role; hidden means gone', async () => {
      let ds = await list(await synced(), ['region', 'code', 'amount', 'seen_on', 'payload', 'tags'])
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [
        { column: 'amount', aggregatable: true, label: 'Amount' }, { column: 'code', hiddenRoles: ['viewer'] }, { column: 'seen_on', hiddenRoles: ['builder', 'viewer'] }, { column: 'region', label: 'Region' },
      ])).dataset
      ds = must(await p().update(w.director, w.directorActor, ds.id, { scopeColumn: 'region' })).dataset
      const ids = async (ctx: OrgAccess) => { const c = must(await p().catalogueFor(ctx, ds.id)); return c.dataset.fields.map((f) => f.id).sort() }
      expect(await ids(w.director)).toEqual(['amount', 'code', 'region', 'seen_on']) // json and array never appear, for anyone
      expect(await ids(w.orgAdmin)).toEqual(['amount', 'code', 'region', 'seen_on'])
      expect(await ids(w.builder)).toEqual(['amount', 'code', 'region'])
      expect(await ids(w.viewer)).toEqual(['amount', 'region'])
      expect(must(await p().catalogueFor(w.builder, ds.id)).dataset.fields.find((f) => f.id === 'amount')).toEqual({ id: 'amount', label: 'Amount', type: 'number', aggregatable: true })
      // `catalogue` is the same view for every dataset
      const all = must(await p().catalogue(w.viewer)).datasets
      expect(all.map((d) => d.key)).toEqual(['units'])
      expect(all[0]!.fields.map((f) => f.id).sort()).toEqual(['amount', 'region'])
    })

    it('a dataset hidden from a role, or without a scope column, is gone for builders and viewers exactly like one that does not exist', async () => {
      let ds = await list(await synced(), ['region', 'amount'])
      const missing = async (ctx: OrgAccess) => JSON.stringify(await p().catalogueFor(ctx, '00000000-0000-4000-8000-000000000000'))
      // no scope column: admins and the director only
      expect(must(await p().catalogueFor(w.orgAdmin, ds.id)).dataset.fields).toHaveLength(2)
      expect(must(await p().catalogueFor(w.director, ds.id)).dataset.fields).toHaveLength(2)
      for (const ctx of [w.builder, w.viewer]) {
        expect(JSON.stringify(await p().catalogueFor(ctx, ds.id))).toBe(await missing(ctx))
        expect(must(await p().catalogue(ctx)).datasets).toEqual([])
      }
      ds = must(await p().update(w.director, w.directorActor, ds.id, { scopeColumn: 'region', hiddenRoles: ['viewer', 'admin'] })).dataset
      expect(must(await p().catalogueFor(w.builder, ds.id)).dataset.key).toBe('units')
      for (const ctx of [w.viewer, w.orgAdmin]) {
        expect(JSON.stringify(await p().catalogueFor(ctx, ds.id)), ctx.role).toBe(await missing(ctx))
        expect(must(await p().catalogue(ctx)).datasets).toEqual([])
      }
      // the director is never hidden from, not by the dataset and not by any field
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', hiddenRoles: ['admin', 'builder', 'viewer'] }])).dataset
      expect(must(await p().catalogueFor(w.director, ds.id)).dataset.fields.map((f) => f.id).sort()).toEqual(['amount', 'region'])
      expect(must(await p().catalogueFor(w.builder, ds.id)).dataset.fields.map((f) => f.id)).toEqual(['amount'])
    })

    it('fields that are missing or changed at the source leave the catalogue until fixed', async () => {
      let ds = await list(await synced(), ['region', 'code', 'amount'])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { scopeColumn: 'region' })).dataset
      w.source.set(RELATION, [{ name: 'region', type: 'text' }, { name: 'amount', type: 'text' }])
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      expect(ds.sourceChanged).toBe(true)
      expect(must(await p().catalogueFor(w.builder, ds.id)).dataset.fields.map((f) => f.id)).toEqual(['region'])
    })

    it('another organisation’s dataset is not found, for its director too', async () => {
      const ds = await list(await synced(), ['region'])
      const d = p()
      const results = [
        await d.get(w.otherDirector, ds.id), await d.update(w.otherDirector, w.directorActor, ds.id, { label: 'Taken' }), await d.remove(w.otherDirector, w.directorActor, ds.id),
        await d.updateFields(w.otherDirector, w.directorActor, ds.id, [{ column: 'region', listed: false }]), await d.syncFields(w.otherDirector, w.directorActor, ds.id), await d.catalogueFor(w.otherDirector, ds.id),
      ]
      for (const r of results) expect(r).toMatchObject({ ok: false, code: 'not_found' })
      expect(must(await d.list(w.otherDirector)).datasets).toEqual([])
      expect(must(await d.catalogue(w.otherDirector)).datasets).toEqual([])
      expect(await get(ds.id)).toMatchObject({ label: 'Units' })
      expect(field(await get(ds.id), 'region').listed).toBe(true)
    })

    it('sync errors are generic sentences; a missing or unreadable relation and a removed allowlist entry are refused', async () => {
      const i = await integration()
      w.source.set(RELATION, COLUMNS)
      const ds = must(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION })).dataset
      // no column visible: nothing to propose
      w.source.set(RELATION, [])
      expect(await p().syncFields(w.director, w.directorActor, ds.id)).toMatchObject({ ok: false, code: 'invalid', error: SYNC_READ_FAILED })
      // the connection is edited so that it no longer lists the relation
      w.source.set(RELATION, COLUMNS)
      must(await w.portal.integrations.save(w.orgAdmin, w.actor, { ...integrationInput({ relations: [SECOND] }), id: i.id, username: undefined, credentials: undefined }))
      expect(await p().syncFields(w.director, w.directorActor, ds.id)).toMatchObject({ ok: false, code: 'invalid', error: RELATION_NOT_ALLOWED })
      // a connection that cannot be reached (the world makes a database named "fail" unreachable)
      const broken = await integration({ name: 'Broken', database: 'will_fail' })
      const bad = must(await p().create(w.director, w.directorActor, { key: 'broken', label: 'Broken', integrationId: broken.id, relation: RELATION })).dataset
      const failed = await p().syncFields(w.director, w.directorActor, bad.id)
      expect(failed).toMatchObject({ ok: false, code: 'invalid' })
      expect(Object.values(CONNECTION_FAILURE)).toContain((failed as { error: string }).error)
      expect(JSON.stringify(failed)).not.toContain(PASSWORD)
      expect(await get(bad.id)).toMatchObject({ fields: [], syncedAt: null })
    })

    it('limits repeated syncs of one dataset', async () => {
      const ds = await synced()
      let last = await p().syncFields(w.director, w.directorActor, ds.id)
      for (let i = 0; i < 15 && last.ok; i++) last = await p().syncFields(w.director, w.directorActor, ds.id)
      expect(last).toMatchObject({ ok: false, code: 'rate_limited', error: expect.stringMatching(/Try again in/) })
    })

    it('deletes, taking its fields along; the audit names changed fields only, never rule values or labels', async () => {
      let ds = await list(await synced({ label: HOSTILE_LABEL }), ['region'])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { scopeColumn: 'region', rowRules: [{ column: 'region', op: 'not_in', values: ['SENTINEL-rule-value-1f2e'], ci: false }], storedTimezone: 'Africa/Johannesburg' })).dataset
      await p().update(w.director, w.directorActor, ds.id, { label: 'Secret label SENTINEL-77' })
      await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', label: 'Secret field label SENTINEL-88' }])
      expect(await p().remove(w.director, w.directorActor, ds.id)).toEqual({ ok: true })
      expect(await p().remove(w.director, w.directorActor, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
      expect(await p().get(w.director, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
      const entries = await auditOf(ds.id)
      expect(entries.map((e) => e.action).sort()).toEqual(['dataset.create', 'dataset.delete', 'dataset.fields', 'dataset.fields', 'dataset.sync', 'dataset.update', 'dataset.update'].sort())
      const text = JSON.stringify(entries)
      for (const secret of ['SENTINEL-rule-value-1f2e', 'SENTINEL-77', 'SENTINEL-88', 'DROP TABLE', 'onerror']) expect(text, secret).not.toContain(secret)
      const updates = entries.filter((e) => e.action === 'dataset.update').map((e) => JSON.parse(e.detail).fields as string[])
      expect(updates).toEqual(expect.arrayContaining([['scopeColumn', 'rowRules', 'storedTimezone'], ['label']]))
      // it can be created again under the same key
      const i = await integration({ name: 'Second source' })
      expect(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION })).toMatchObject({ ok: true })
    })

    it('deleting the connection takes its datasets away', async () => {
      const ds = await synced()
      const i = must(await w.portal.integrations.list(w.orgAdmin)).rows.find((r) => r.id === ds.integrationId)!
      expect(await w.portal.integrations.remove(w.orgAdmin, w.actor, i.id)).toEqual({ ok: true })
      expect(await p().get(w.director, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
    })
  })
}
