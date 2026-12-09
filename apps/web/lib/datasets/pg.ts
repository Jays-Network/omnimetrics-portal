import type postgres from 'postgres'
import { CONNECTION_FAILURE } from '@/lib/admin/integration-messages'
import type { Result } from '@/lib/admin/types'
import { writeAudit } from '@/lib/audit'
import { categorise, prepareTarget } from '@/lib/integrations/test-connection'
import { withRateLimit } from '@/lib/rate-limit'
import { withOrg } from '@/lib/portal/pg/context'
import { assertOrgCtx, type OrgCtx } from '@/lib/portal/pg/org'
import { isUuid, type Tx } from '@/lib/portal/pg/tx'
import type { Actor } from '@/lib/portal/mock/admin' // type only
import { columnsDriver, parseRelation } from './introspect'
import {
  catalogueOf, isSourceChanged, planDatasetPatch, planFieldPatches, planSync, sortFields, toFieldRow, type StoredDataset, type StoredField,
} from './logic'
import {
  BAD_INPUT, DatasetCreateSchema, INTEGRATION_DISABLED, KEY_TAKEN, MAX_RULE_VALUES, NAMED_QUERY_UNAVAILABLE, NOT_FOUND, RELATION_NOT_ALLOWED, RELATION_RE, SOURCE_REQUIRED, SYNC_READ_FAILED, syncLimited,
  type CatalogueDataset, type DatasetCreate, type DatasetPatch, type DatasetRow, type FieldPatch, type FieldType, type RoleId, type RowRule, type SyncSummary,
} from './model'

// app_datasets and app_dataset_fields (007, 010, 013), over the tenant path only: withOrg, explicit org_id filters on top of RLS,
// parameterised SQL, NotFound for foreign ids. Audit rows are written in the same transaction and name changed fields only, never
// values. Everything stored here is UNTRUSTED TEXT (it may have been inserted directly): it is returned as data and never
// interpreted. No SQL text is stored or accepted. Exports are exactly the repository functions (the isolation matrix counts them).

const gone: Result<never> = { ok: false, code: 'not_found', error: NOT_FOUND }
const invalid = (error: string): Result<never> => ({ ok: false, code: 'invalid', error })

/** The manage functions: builders, viewers and everyone else without the capability get not_found. */
function refusal(ctx: OrgCtx): Result<never> | null {
  assertOrgCtx(ctx)
  return ctx.capabilities.includes('datasets.manage') ? null : gone
}

/** A database error carries the statement's parameters: nothing of it is passed on, only the SQLSTATE. */
function failed(what: string, error: unknown): never {
  const code = (error as { code?: string }).code
  throw new Error(`datasets: ${what} failed (${/^[0-9A-Z]{5}$/.test(code ?? '') ? code : 'unexpected'})`)
}

interface DsRow {
  id: string; key: string; label: string; integration_id: string; integration_name: string; relation: string | null; named_query: string | null
  hidden_roles: string[]; scope_column: string | null; row_rules: unknown; stored_timezone: string; synced_at: Date | null; created_at: Date; updated_at: Date
}
interface FRow {
  dataset_id: string; column_name: string; label: string; type: string; aggregatable: boolean; position: number; hidden_roles: string[]
  listed: boolean; source_type: string | null; missing: boolean
}

/** Whatever is stored as rules, as plain data of the right shape. A hostile value stays a string: it is rendered as text. */
function readRules(raw: unknown): RowRule[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 20).map((x) => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    return {
      column: String(r.column ?? ''),
      op: r.op === 'not_in' ? 'not_in' : 'in',
      values: Array.isArray(r.values) ? r.values.slice(0, MAX_RULE_VALUES).map((v) => String(v)) : [],
      ci: r.ci === true,
    }
  })
}

const storedField = (r: FRow): StoredField => ({
  column: r.column_name, label: r.label, type: r.type as FieldType, aggregatable: r.aggregatable, position: r.position, hiddenRoles: r.hidden_roles as RoleId[],
  listed: r.listed, sourceType: r.source_type as FieldType | null, missing: r.missing,
})
const storedDataset = (r: DsRow): StoredDataset => ({
  id: r.id, key: r.key, label: r.label, integrationId: r.integration_id, relation: r.relation, namedQuery: r.named_query, hiddenRoles: r.hidden_roles as RoleId[],
  scopeColumn: r.scope_column, rowRules: readRules(r.row_rules), storedTimezone: r.stored_timezone,
})
const publicRow = (r: DsRow, fields: StoredField[]): DatasetRow => ({
  ...storedDataset(r), integrationName: r.integration_name, sourceChanged: isSourceChanged(fields), syncedAt: r.synced_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), fields: sortFields(fields).map(toFieldRow),
})

const selectDatasets = (tx: Tx, orgId: string, id: string | null) => tx<DsRow[]>`
  SELECT d.id, d.key, d.label, d.integration_id, i.name AS integration_name, d.relation, d.named_query, d.hidden_roles, d.scope_column, d.row_rules,
         d.stored_timezone, d.synced_at, d.created_at, d.updated_at
    FROM app_datasets d
    JOIN app_integrations i ON i.org_id = d.org_id AND i.id = d.integration_id
   WHERE d.org_id = ${orgId} AND (${id}::uuid IS NULL OR d.id = ${id}::uuid)
   ORDER BY lower(d.label), d.key`

const selectFields = (tx: Tx, orgId: string, id: string | null) => tx<FRow[]>`
  SELECT dataset_id, column_name, label, type, aggregatable, position, hidden_roles, listed, source_type, missing
    FROM app_dataset_fields
   WHERE org_id = ${orgId} AND (${id}::uuid IS NULL OR dataset_id = ${id}::uuid)
   ORDER BY dataset_id, position, column_name`

/** Datasets with their stored fields, in one round trip each. */
async function loadAll(tx: Tx, orgId: string, id: string | null): Promise<{ row: DsRow; fields: StoredField[] }[]> {
  const rows = await selectDatasets(tx, orgId, id)
  const fields = await selectFields(tx, orgId, id)
  const by = new Map<string, StoredField[]>()
  for (const f of fields) by.set(f.dataset_id, [...(by.get(f.dataset_id) ?? []), storedField(f)])
  return rows.map((row) => ({ row, fields: by.get(row.id) ?? [] }))
}

/** One dataset, row-locked for the rest of the transaction (a write must not race another). */
async function loadForUpdate(tx: Tx, orgId: string, id: string) {
  const locked = await tx`SELECT id FROM app_datasets WHERE id = ${id} AND org_id = ${orgId} FOR UPDATE`
  if (!locked.length) return null
  return (await loadAll(tx, orgId, id))[0] ?? null
}

const touch = (tx: Tx, orgId: string, id: string) => tx`UPDATE app_datasets SET updated_at = now() WHERE id = ${id} AND org_id = ${orgId}`
const audit = (ctx: OrgCtx, actor: Actor, tx: Tx, action: string, id: string, detail: Record<string, unknown>) =>
  writeAudit({ ctx, action, targetType: 'dataset', targetId: id, detail, ip: actor.ip }, tx)
const who = (ctx: OrgCtx) => ({ role: ctx.role, isPlatform: ctx.isPlatform })

// ------------------------------------------------------------------ manage (datasets.manage = director)
export async function list(ctx: OrgCtx): Promise<Result<{ datasets: DatasetRow[] }>> {
  const no = refusal(ctx)
  if (no) return no
  const all = await withOrg(ctx, (tx) => loadAll(tx, ctx.org.id, null))
  return { ok: true, datasets: all.map((d) => publicRow(d.row, d.fields)) }
}

export async function get(ctx: OrgCtx, id: string): Promise<Result<{ dataset: DatasetRow }>> {
  const no = refusal(ctx)
  if (no) return no
  if (!isUuid(id)) return gone
  const found = (await withOrg(ctx, (tx) => loadAll(tx, ctx.org.id, id)))[0]
  return found ? { ok: true, dataset: publicRow(found.row, found.fields) } : gone
}

export async function create(ctx: OrgCtx, actor: Actor, input: DatasetCreate): Promise<Result<{ dataset: DatasetRow }>> {
  const no = refusal(ctx)
  if (no) return no
  const parsed = DatasetCreateSchema.safeParse(input)
  if (!parsed.success) return invalid(BAD_INPUT)
  const v = parsed.data
  if (v.namedQuery !== undefined) return invalid(NAMED_QUERY_UNAVAILABLE)
  if (!v.relation) return invalid(SOURCE_REQUIRED)
  if (!isUuid(v.integrationId)) return gone
  try {
    return await withOrg(ctx, async (tx) => {
      const [integration] = await tx<{ id: string; relation_allowlist: string[]; status: string }[]>`
        SELECT id, relation_allowlist, status FROM app_integrations WHERE id = ${v.integrationId} AND org_id = ${ctx.org.id}`
      if (!integration) return gone // another organisation's integration looks like none (the composite FK is the backstop)
      if (integration.status !== 'active') return invalid(INTEGRATION_DISABLED)
      // The relation must appear EXACTLY in the integration's allowlist: no case folding, no schema guessing.
      if (!RELATION_RE.test(v.relation!) || !integration.relation_allowlist.includes(v.relation!)) return invalid(RELATION_NOT_ALLOWED)
      const hidden = [...new Set(v.hiddenRoles ?? [])]
      const [made] = await tx<{ id: string }[]>`
        INSERT INTO app_datasets (org_id, integration_id, key, label, relation, hidden_roles)
        VALUES (${ctx.org.id}, ${integration.id}, ${v.key}, ${v.label}, ${v.relation!}, ${tx.array(hidden, 1009)})
        RETURNING id`
      await audit(ctx, actor, tx, 'dataset.create', made!.id, { fields: ['key', 'label', 'integration', 'relation', ...(hidden.length ? ['hiddenRoles'] : [])] })
      const created = (await loadAll(tx, ctx.org.id, made!.id))[0]!
      return { ok: true as const, dataset: publicRow(created.row, created.fields) }
    })
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === '23505') return invalid(KEY_TAKEN)
    if (code === '23503') return gone
    return failed('create', error)
  }
}

export async function update(ctx: OrgCtx, actor: Actor, id: string, patch: DatasetPatch): Promise<Result<{ dataset: DatasetRow }>> {
  const no = refusal(ctx)
  if (no) return no
  if (!isUuid(id)) return gone
  try {
    return await withOrg(ctx, async (tx) => {
      const found = await loadForUpdate(tx, ctx.org.id, id)
      if (!found) return gone
      const plan = planDatasetPatch(storedDataset(found.row), found.fields, patch)
      if (!plan.ok) return invalid(plan.error)
      if (plan.changed.length === 0) return { ok: true as const, dataset: publicRow(found.row, found.fields) }
      const n = plan.next
      await tx`
        UPDATE app_datasets
           SET label = ${n.label}, hidden_roles = ${tx.array(n.hiddenRoles, 1009)}, scope_column = ${n.scopeColumn},
               row_rules = ${tx.json(n.rowRules as unknown as postgres.JSONValue)}, stored_timezone = ${n.storedTimezone}, updated_at = now()
         WHERE id = ${id} AND org_id = ${ctx.org.id}`
      await audit(ctx, actor, tx, 'dataset.update', id, { fields: plan.changed })
      const after = (await loadAll(tx, ctx.org.id, id))[0]!
      return { ok: true as const, dataset: publicRow(after.row, after.fields) }
    })
  } catch (error) {
    return failed('update', error)
  }
}

/** The fields go with it (007: ON DELETE CASCADE). */
export async function remove(ctx: OrgCtx, actor: Actor, id: string): Promise<Result> {
  const no = refusal(ctx)
  if (no) return no
  if (!isUuid(id)) return gone
  return withOrg(ctx, async (tx) => {
    const [done] = await tx<{ key: string }[]>`DELETE FROM app_datasets WHERE id = ${id} AND org_id = ${ctx.org.id} RETURNING key`
    if (!done) return gone
    await audit(ctx, actor, tx, 'dataset.delete', id, { fields: [], key: done.key })
    return { ok: true as const }
  })
}

export async function updateFields(ctx: OrgCtx, actor: Actor, id: string, patches: FieldPatch[]): Promise<Result<{ dataset: DatasetRow }>> {
  const no = refusal(ctx)
  if (no) return no
  if (!isUuid(id)) return gone
  try {
    return await withOrg(ctx, async (tx) => {
      const found = await loadForUpdate(tx, ctx.org.id, id)
      if (!found) return gone
      const plan = planFieldPatches(storedDataset(found.row), found.fields, patches)
      if (!plan.ok) return invalid(plan.error)
      if (plan.changedRows.length === 0) return { ok: true as const, dataset: publicRow(found.row, found.fields) }
      for (const f of plan.changedRows) {
        await tx`
          UPDATE app_dataset_fields
             SET label = ${f.label}, type = ${f.type}, aggregatable = ${f.aggregatable}, position = ${f.position},
                 hidden_roles = ${tx.array(f.hiddenRoles, 1009)}, listed = ${f.listed}
           WHERE org_id = ${ctx.org.id} AND dataset_id = ${id} AND column_name = ${f.column}`
      }
      await touch(tx, ctx.org.id, id)
      await audit(ctx, actor, tx, 'dataset.fields', id, { fields: plan.changed, columns: plan.changedRows.length })
      const after = (await loadAll(tx, ctx.org.id, id))[0]!
      return { ok: true as const, dataset: publicRow(after.row, after.fields) }
    })
  } catch (error) {
    return failed('fields', error)
  }
}

/**
 * Reads the column list of the dataset's ONE relation from the source (information_schema.columns, never a row of data)
 * and proposes it: new columns arrive NOT listed. Same connection machinery as the connection test. Errors are the
 * category vocabulary of that test; the driver's text is never returned.
 */
export async function syncFields(ctx: OrgCtx, actor: Actor, id: string): Promise<Result<{ dataset: DatasetRow; summary: SyncSummary }>> {
  const no = refusal(ctx)
  if (no) return no
  if (!isUuid(id)) return gone
  // 1. what to read, re-checked against the allowlist NOW (the connection may have been edited since the dataset was made)
  const start = await withOrg(ctx, async (tx) => {
    const found = (await loadAll(tx, ctx.org.id, id))[0]
    if (!found) return null
    const [integration] = await tx<{ relation_allowlist: string[] }[]>`SELECT relation_allowlist FROM app_integrations WHERE id = ${found.row.integration_id} AND org_id = ${ctx.org.id}`
    return { ds: storedDataset(found.row), allowed: integration?.relation_allowlist ?? [] }
  })
  if (!start) return gone
  const relation = start.ds.relation && start.allowed.includes(start.ds.relation) ? parseRelation(start.ds.relation) : null
  if (!relation) return invalid(RELATION_NOT_ALLOWED)

  const tried = await withRateLimit(`dataset.sync\n${ctx.org.id}\n${id}`, async (): Promise<Result<{ dataset: DatasetRow; summary: SyncSummary }>> => {
    // 2. connect outside any app transaction
    const prepared = await prepareTarget(ctx, start.ds.integrationId)
    if (!prepared) return gone
    if ('fail' in prepared) return invalid(CONNECTION_FAILURE[prepared.fail])
    let source
    try {
      source = await columnsDriver.read(prepared.target, relation)
    } catch (error) {
      return invalid(CONNECTION_FAILURE[categorise(error, prepared.target.sslMode)])
    }
    if (source.length === 0) return invalid(SYNC_READ_FAILED) // no such relation, or no column the login may see: nothing to propose
    // 3. merge and store
    try {
      return await withOrg(ctx, async (tx) => {
        const found = await loadForUpdate(tx, ctx.org.id, id)
        if (!found) return gone
        const plan = planSync(found.fields, source)
        for (const f of plan.changedRows) {
          await tx`
            INSERT INTO app_dataset_fields (org_id, dataset_id, column_name, label, type, aggregatable, position, hidden_roles, listed, source_type, missing)
            VALUES (${ctx.org.id}, ${id}, ${f.column}, ${f.label}, ${f.type}, ${f.aggregatable}, ${f.position}, ${tx.array(f.hiddenRoles, 1009)}, ${f.listed}, ${f.sourceType}, ${f.missing})
            ON CONFLICT (org_id, dataset_id, column_name)
            DO UPDATE SET type = EXCLUDED.type, aggregatable = EXCLUDED.aggregatable, source_type = EXCLUDED.source_type, missing = EXCLUDED.missing`
        }
        await tx`UPDATE app_datasets SET synced_at = now(), updated_at = now() WHERE id = ${id} AND org_id = ${ctx.org.id}`
        await audit(ctx, actor, tx, 'dataset.sync', id, { ...plan.summary })
        const after = (await loadAll(tx, ctx.org.id, id))[0]!
        return { ok: true as const, dataset: publicRow(after.row, after.fields), summary: plan.summary }
      })
    } catch (error) {
      return failed('sync', error)
    }
  })
  if (tried.limited) return { ok: false, code: 'rate_limited', error: syncLimited(tried.retryAfter) }
  return tried.result
}

// ------------------------------------------------------------------ catalogue (any role that can view dashboards)
/** Every dataset this role may use, with only the listed fields it may see. Hidden means gone. */
export async function catalogue(ctx: OrgCtx): Promise<Result<{ datasets: CatalogueDataset[] }>> {
  assertOrgCtx(ctx)
  if (!ctx.capabilities.includes('dashboards.view')) return gone
  const all = await withOrg(ctx, (tx) => loadAll(tx, ctx.org.id, null))
  const datasets = all.flatMap((d) => catalogueOf(storedDataset(d.row), d.fields, who(ctx)) ?? [])
  return { ok: true, datasets }
}

/** One dataset's catalogue. A hidden dataset, another organisation's id and a random id all answer the same. */
export async function catalogueFor(ctx: OrgCtx, datasetId: string): Promise<Result<{ dataset: CatalogueDataset }>> {
  assertOrgCtx(ctx)
  if (!ctx.capabilities.includes('dashboards.view')) return gone
  if (!isUuid(datasetId)) return gone
  const found = (await withOrg(ctx, (tx) => loadAll(tx, ctx.org.id, datasetId)))[0]
  const dataset = found && catalogueOf(storedDataset(found.row), found.fields, who(ctx))
  return dataset ? { ok: true, dataset } : gone
}
