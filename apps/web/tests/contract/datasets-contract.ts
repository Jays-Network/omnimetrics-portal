import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrgAccess } from '@omnimetrics/types'
import { CONNECTION_FAILURE } from '@/lib/admin/integration-messages'
import type { IntegrationInput } from '@/lib/admin/types'
import {
  BAD_INPUT, BAD_ZONE, CANNOT_LIST_MISSING, CANNOT_LIST_UNSUPPORTED, KEY_TAKEN, NAMED_QUERY_UNAVAILABLE, NOT_AGGREGATABLE, RELATION_NOT_ALLOWED, SYNC_READ_FAILED, UNKNOWN_COLUMN,
  type DatasetRow, type SourceColumn,
} from '@/lib/datasets/model'
import type { Portal } from '@/lib/portal'

// Datasets: the same assertions for the mock and for pgPortal. Nothing here names a source: the relation, the columns and
// every value are made up. The source is a table the test fills (`source`): the world connects it to its own connector.

export interface DatasetsWorld {
  portal: Portal
  /** Organisation A: the director and an org admin (both hold datasets.manage) and a User (does not). */
  director: OrgAccess
  orgAdmin: OrgAccess
  user: OrgAccess
  /** Organisation B: its admin and the director standing in it. */
  otherAdmin: OrgAccess
  otherDirector: OrgAccess
  actor: { id: string; username: string }
  directorActor: { id: string; username: string }
  host: string
  /** Sets the connection's status directly (nothing in the portal disables a connection yet). */
  setIntegrationDisabled(integrationId: string, disabled: boolean): Promise<void>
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

    it('Users get not_found from every manage function', async () => {
      const ds = await synced()
      const i = await integration({ name: 'Another' })
      for (const ctx of [w.user]) {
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

    it('an organisation admin creates, lists, updates fields, syncs and deletes datasets in their own organisation', async () => {
      const i = await integration()
      w.source.set(RELATION, COLUMNS)
      const made = must(await p().create(w.orgAdmin, w.actor, { key: 'admin_units', label: 'Admin units', integrationId: i.id, relation: RELATION })).dataset
      expect(must(await p().list(w.orgAdmin)).datasets.map((d) => d.key)).toEqual(['admin_units'])
      expect(must(await p().get(w.orgAdmin, made.id)).dataset.id).toBe(made.id)
      const synced1 = must(await p().syncFields(w.orgAdmin, w.actor, made.id)) // the injected connector reports the columns
      expect(synced1.summary).toMatchObject({ added: 7 })
      const edited = must(await p().updateFields(w.orgAdmin, w.actor, made.id, [{ column: 'amount', listed: true, aggregatable: true, label: 'Amount' }])).dataset
      expect(field(edited, 'amount')).toMatchObject({ listed: true, aggregatable: true, label: 'Amount' })
      expect(must(await p().update(w.orgAdmin, w.actor, made.id, { label: 'Renamed', storedTimezone: 'Europe/London' })).dataset).toMatchObject({ label: 'Renamed', storedTimezone: 'Europe/London' })
      expect(await p().remove(w.orgAdmin, w.actor, made.id)).toEqual({ ok: true })
      expect(must(await p().list(w.orgAdmin)).datasets).toEqual([])
      // and the director can manage the same organisation's datasets
      expect(must(await p().list(w.director)).datasets).toEqual([])
    })

    it('creates from an allowlisted relation, with nothing listed and the defaults of a new dataset', async () => {
      const i = await integration()
      const made = must(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION, hiddenRoles: ['user'] })).dataset
      expect(made).toMatchObject({
        key: 'units', label: 'Units', integrationId: i.id, integrationName: 'Datasets source', relation: RELATION, namedQuery: null, hiddenRoles: ['user'],
        storedTimezone: 'UTC', sourceChanged: false, syncedAt: null, fields: [],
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
        { column: 'region', listed: true, label: 'Region', hiddenRoles: ['user'], position: 3 }, { column: 'amount', listed: true, aggregatable: true, label: 'Amount' }, { column: 'code', label: 'Code (kept)' },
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
      expect(field(ds, 'region')).toMatchObject({ label: 'Region', listed: true, type: 'text', sourceType: 'number', status: 'changed', hiddenRoles: ['user'], position: 3 })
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
        { column: 'region', listed: true, label: 'Area', position: 9, hiddenRoles: ['user', 'admin'] }, { column: 'amount', listed: true, aggregatable: true },
        { column: 'payload', listed: true }, { column: 'tags', listed: true },
      ])).dataset
      expect(field(ds, 'region')).toMatchObject({ label: 'Area', position: 9, listed: true })
      expect([...field(ds, 'region').hiddenRoles].sort()).toEqual(['admin', 'user'])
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

    it('the stored time zone is validated on save: an IANA name or UTC, nothing else; and rules or scope are no longer accepted', async () => {
      const ds = await synced()
      expect(must(await p().update(w.director, w.directorActor, ds.id, { storedTimezone: 'Africa/Johannesburg' })).dataset.storedTimezone).toBe('Africa/Johannesburg')
      const before = await get(ds.id)
      const bad = async (patch: object, error: string) => {
        expect(await p().update(w.director, w.directorActor, ds.id, patch as never), JSON.stringify(patch).slice(0, 80)).toMatchObject({ ok: false, code: 'invalid', error })
        expect(await get(ds.id)).toEqual(before)
      }
      await bad({ storedTimezone: 'Mars/Olympus' }, BAD_ZONE)
      await bad({ storedTimezone: 'utc' }, BAD_ZONE)
      await bad({ storedTimezone: '' }, BAD_ZONE)
      await bad({ storedTimezone: 'x'.repeat(65) }, BAD_ZONE)
      await bad({ scopeColumn: 'region' }, BAD_INPUT)
      await bad({ rowRules: [] }, BAD_INPUT)
      await bad({ label: '   ' }, BAD_INPUT)
      expect(must(await p().update(w.director, w.directorActor, ds.id, { storedTimezone: 'UTC' })).dataset.storedTimezone).toBe('UTC')
    })

    it('labels are only ever data: hostile text is stored and returned as it was written', async () => {
      const ds = await list(await synced({ label: HOSTILE_LABEL }), ['region'])
      expect(ds.label).toBe(HOSTILE_LABEL)
      expect(await get(ds.id)).toEqual(ds)
      expect(must(await p().list(w.director)).datasets).toEqual([ds])
      // a hostile label also on a field
      const named = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', label: HOSTILE_LABEL.slice(0, 120) }])).dataset
      expect(field(named, 'region').label).toBe(HOSTILE_LABEL.slice(0, 120))
      expect(must(await p().list(w.director)).datasets).toHaveLength(1) // nothing was executed
    })

    it('the catalogue holds only listed, visible, usable fields of the caller’s role; hidden means gone', async () => {
      let ds = await list(await synced(), ['region', 'code', 'amount', 'seen_on', 'payload', 'tags'])
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [
        { column: 'amount', aggregatable: true, label: 'Amount' }, { column: 'code', hiddenRoles: ['admin'] }, { column: 'seen_on', hiddenRoles: ['user'] }, { column: 'region', label: 'Region' },
      ])).dataset
      const ids = async (ctx: OrgAccess) => { const c = must(await p().catalogueFor(ctx, ds.id)); return c.dataset.fields.map((f) => f.id).sort() }
      expect(await ids(w.director)).toEqual(['amount', 'code', 'region', 'seen_on']) // json and array never appear, for anyone
      expect(await ids(w.orgAdmin)).toEqual(['amount', 'region', 'seen_on']) // `code` is hidden from Admins
      expect(await ids(w.user)).toEqual(['amount', 'code', 'region']) // `seen_on` is hidden from Users
      expect(must(await p().catalogueFor(w.user, ds.id)).dataset.fields.find((f) => f.id === 'amount')).toEqual({ id: 'amount', label: 'Amount', type: 'number', aggregatable: true })
      // `catalogue` is the same view for every dataset
      const all = must(await p().catalogue(w.user)).datasets
      expect(all.map((d) => d.key)).toEqual(['units'])
      expect(all[0]!.fields.map((f) => f.id).sort()).toEqual(['amount', 'code', 'region'])
    })

    it('a dataset hidden from a role is gone for it exactly like one that does not exist; otherwise every role sees it', async () => {
      let ds = await list(await synced(), ['region', 'amount'])
      const missing = async (ctx: OrgAccess) => JSON.stringify(await p().catalogueFor(ctx, '00000000-0000-4000-8000-000000000000'))
      // nothing hidden: every role sees it (there is no scope column or rule to withhold it)
      for (const ctx of [w.orgAdmin, w.director, w.user]) {
        expect(must(await p().catalogueFor(ctx, ds.id)).dataset.fields, ctx.role).toHaveLength(2)
        expect(must(await p().catalogue(ctx)).datasets.map((d) => d.key)).toEqual(['units'])
      }
      ds = must(await p().update(w.director, w.directorActor, ds.id, { hiddenRoles: ['admin'] })).dataset
      expect(must(await p().catalogueFor(w.user, ds.id)).dataset.key).toBe('units')
      expect(JSON.stringify(await p().catalogueFor(w.orgAdmin, ds.id))).toBe(await missing(w.orgAdmin))
      expect(must(await p().catalogue(w.orgAdmin)).datasets).toEqual([])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { hiddenRoles: ['user'] })).dataset
      expect(must(await p().catalogueFor(w.orgAdmin, ds.id)).dataset.key).toBe('units')
      expect(JSON.stringify(await p().catalogueFor(w.user, ds.id))).toBe(await missing(w.user))
      expect(must(await p().catalogue(w.user)).datasets).toEqual([])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { hiddenRoles: ['user', 'admin'] })).dataset // hidden from BOTH: the developer only
      for (const ctx of [w.user, w.orgAdmin]) expect(JSON.stringify(await p().catalogueFor(ctx, ds.id)), ctx.role).toBe(await missing(ctx))
      expect(must(await p().catalogueFor(w.director, ds.id)).dataset.key).toBe('units')
      ds = must(await p().update(w.director, w.directorActor, ds.id, { hiddenRoles: ['admin'] })).dataset
      // the director is never hidden from, not by the dataset and not by any field
      ds = must(await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', hiddenRoles: ['admin', 'user'] }])).dataset
      expect(must(await p().catalogueFor(w.director, ds.id)).dataset.fields.map((f) => f.id).sort()).toEqual(['amount', 'region'])
      expect(must(await p().catalogueFor(w.user, ds.id)).dataset.fields.map((f) => f.id)).toEqual(['amount'])
    })

    it('fields that are missing or changed at the source leave the catalogue until fixed', async () => {
      let ds = await list(await synced(), ['region', 'code', 'amount'])
      w.source.set(RELATION, [{ name: 'region', type: 'text' }, { name: 'amount', type: 'text' }])
      ds = must(await p().syncFields(w.director, w.directorActor, ds.id)).dataset
      expect(ds.sourceChanged).toBe(true)
      expect(must(await p().catalogueFor(w.user, ds.id)).dataset.fields.map((f) => f.id)).toEqual(['region'])
    })

    it('another organisation’s dataset is not found, for its admin and its director too', async () => {
      const ds = await list(await synced(), ['region'])
      const d = p()
      for (const [other, actor] of [[w.otherDirector, w.directorActor], [w.otherAdmin, w.actor]] as const) {
        const results = [
          await d.get(other, ds.id), await d.update(other, actor, ds.id, { label: 'Taken' }), await d.remove(other, actor, ds.id),
          await d.updateFields(other, actor, ds.id, [{ column: 'region', listed: false }]), await d.syncFields(other, actor, ds.id), await d.catalogueFor(other, ds.id),
        ]
        for (const r of results) expect(r, other.role).toMatchObject({ ok: false, code: 'not_found' })
        expect(must(await d.list(other)).datasets).toEqual([])
        expect(must(await d.catalogue(other)).datasets).toEqual([])
      }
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

    it('deletes, taking its fields along; the audit names changed fields only, never labels', async () => {
      let ds = await list(await synced({ label: HOSTILE_LABEL }), ['region'])
      ds = must(await p().update(w.director, w.directorActor, ds.id, { storedTimezone: 'Africa/Johannesburg' })).dataset
      await p().update(w.director, w.directorActor, ds.id, { label: 'Secret label SENTINEL-77' })
      await p().updateFields(w.director, w.directorActor, ds.id, [{ column: 'region', label: 'Secret field label SENTINEL-88' }])
      expect(await p().remove(w.director, w.directorActor, ds.id)).toEqual({ ok: true })
      expect(await p().remove(w.director, w.directorActor, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
      expect(await p().get(w.director, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
      const entries = await auditOf(ds.id)
      expect(entries.map((e) => e.action).sort()).toEqual(['dataset.create', 'dataset.delete', 'dataset.fields', 'dataset.fields', 'dataset.sync', 'dataset.update', 'dataset.update'].sort())
      const text = JSON.stringify(entries)
      for (const secret of ['SENTINEL-77', 'SENTINEL-88', 'DROP TABLE', 'onerror']) expect(text, secret).not.toContain(secret)
      const updates = entries.filter((e) => e.action === 'dataset.update').map((e) => JSON.parse(e.detail).fields as string[])
      expect(updates).toEqual(expect.arrayContaining([['storedTimezone'], ['label']]))
      // it can be created again under the same key
      const i = await integration({ name: 'Second source' })
      expect(await p().create(w.director, w.directorActor, { key: 'units', label: 'Units', integrationId: i.id, relation: RELATION })).toMatchObject({ ok: true })
    })

    it('a dataset leaves the catalogue when its relation is dropped from the allowlist or its connection is disabled, and returns when restored; admins still manage it', async () => {
      const ds = await list(await synced(), ['region'])
      const i = must(await w.portal.integrations.list(w.orgAdmin)).rows.find((r) => r.id === ds.integrationId)!
      const present = async (ctx: OrgAccess) => {
        const all = must(await p().catalogue(ctx)).datasets.some((d) => d.id === ds.id)
        const one = await p().catalogueFor(ctx, ds.id)
        expect(one.ok, ctx.role).toBe(all)
        if (!one.ok) expect(one).toMatchObject({ code: 'not_found' })
        return all
      }
      const everyone = [w.director, w.orgAdmin, w.user]
      const managed = async () => expect(must(await p().list(w.orgAdmin)).datasets.map((d) => d.id)).toContain(ds.id)
      for (const ctx of everyone) expect(await present(ctx), ctx.role).toBe(true)
      const save = (relations: string[]) => w.portal.integrations.save(w.orgAdmin, w.actor, { ...integrationInput({ relations }), id: i.id, username: undefined, credentials: undefined })
      // relation removed from the allowlist
      must(await save([SECOND]))
      for (const ctx of everyone) expect(await present(ctx), ctx.role).toBe(false)
      await managed()
      expect(must(await p().get(w.orgAdmin, ds.id)).dataset.id).toBe(ds.id)
      must(await save([RELATION, SECOND]))
      for (const ctx of everyone) expect(await present(ctx), ctx.role).toBe(true)
      // connection disabled
      await w.setIntegrationDisabled(i.id, true)
      for (const ctx of everyone) expect(await present(ctx), ctx.role).toBe(false)
      await managed()
      await w.setIntegrationDisabled(i.id, false)
      for (const ctx of everyone) expect(await present(ctx), ctx.role).toBe(true)
    })

    it('deleting the connection takes its datasets away', async () => {
      const ds = await synced()
      const i = must(await w.portal.integrations.list(w.orgAdmin)).rows.find((r) => r.id === ds.integrationId)!
      expect(await w.portal.integrations.remove(w.orgAdmin, w.actor, i.id)).toEqual({ ok: true })
      expect(await p().get(w.director, ds.id)).toMatchObject({ ok: false, code: 'not_found' })
    })
  })
}
