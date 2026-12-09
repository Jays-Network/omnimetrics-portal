import type { OrgAccess } from '@omnimetrics/types'
import { CONNECTION_FAILURE } from '@/lib/admin/integration-messages'
import { redact } from '@/lib/admin/redact'
import type { AuditEntry, Result } from '@/lib/admin/types'
import { withRateLimit } from '@/lib/rate-limit'
import { clock, db, nextId, type MDataset } from '@/lib/portal/mock/admin-store'
import type { Actor } from '@/lib/portal/mock/admin' // type only
import { parseRelation } from './introspect'
import { catalogueOf, isSourceChanged, planDatasetPatch, planFieldPatches, planSync, sortFields, toFieldRow, type StoredDataset } from './logic'
import {
  BAD_INPUT, DatasetCreateSchema, INTEGRATION_DISABLED, KEY_TAKEN, NAMED_QUERY_UNAVAILABLE, NOT_FOUND, RELATION_NOT_ALLOWED, RELATION_RE, SOURCE_REQUIRED, SYNC_READ_FAILED, syncLimited,
  type CatalogueDataset, type DatasetCreate, type DatasetPatch, type DatasetRow, type DatasetsApi, type FieldPatch, type SyncSummary,
} from './model'

// MOCK implementation of the datasets repository: same function list, same result shapes, same rules (logic.ts is shared
// with pg). In memory; nothing is stored or sent anywhere. The "source" is a table of column lists in the mock store.
type Ctx = Pick<OrgAccess, 'org' | 'role' | 'isPlatform' | 'capabilities'>

const gone: Result<never> = { ok: false, code: 'not_found', error: NOT_FOUND }
const invalid = (error: string): Result<never> => ({ ok: false, code: 'invalid', error })
const nowIso = () => new Date(clock.now()).toISOString()
const can = (c: Ctx, cap: OrgAccess['capabilities'][number]) => c.capabilities.includes(cap)
const manage = (c: Ctx): Result<never> | null => (can(c, 'datasets.manage') ? null : gone)
const who = (c: Ctx) => ({ role: c.role, isPlatform: c.isPlatform })

const store = (c: Ctx): MDataset[] => {
  const all = db().datasets
  if (!all.has(c.org.id)) all.set(c.org.id, [])
  return all.get(c.org.id)!
}
const find = (c: Ctx, id: string) => store(c).find((d) => d.ds.id === id)

function audit(c: Ctx, actor: Actor, action: string, targetId: string, detail: Record<string, unknown>) {
  const e: AuditEntry = { id: nextId('a'), at: nowIso(), orgId: c.org.id, actor: actor.username, action, targetType: 'dataset', targetId, detail: JSON.stringify(redact(detail)) }
  db().audit.push(e)
}

function publicRow(c: Ctx, d: MDataset): DatasetRow {
  const integration = (db().integrations.get(c.org.id) ?? []).find((i) => i.id === d.ds.integrationId)
  return {
    ...structuredClone(d.ds), integrationName: integration?.name ?? '', sourceChanged: isSourceChanged(d.fields), syncedAt: d.syncedAt, createdAt: d.createdAt, updatedAt: d.updatedAt,
    fields: sortFields(d.fields).map(toFieldRow),
  }
}

const sourceOf = (c: Ctx, d: MDataset) => {
  const i = (db().integrations.get(c.org.id) ?? []).find((x) => x.id === d.ds.integrationId)
  return { active: !!i && !i.disabled, allowlist: i?.relations ?? [] }
}

const labelOrder = (a: MDataset, b: MDataset) => a.ds.label.toLowerCase().localeCompare(b.ds.label.toLowerCase()) || a.ds.key.localeCompare(b.ds.key)

export const mockDatasets: DatasetsApi = {
  async list(c) {
    const no = manage(c)
    if (no) return no
    return { ok: true, datasets: [...store(c)].sort(labelOrder).map((d) => publicRow(c, d)) }
  },
  async get(c, id) {
    const no = manage(c)
    if (no) return no
    const d = find(c, id)
    return d ? { ok: true, dataset: publicRow(c, d) } : gone
  },
  async create(c, actor, input: DatasetCreate) {
    const no = manage(c)
    if (no) return no
    const parsed = DatasetCreateSchema.safeParse(input)
    if (!parsed.success) return invalid(BAD_INPUT)
    const v = parsed.data
    if (v.namedQuery !== undefined) return invalid(NAMED_QUERY_UNAVAILABLE)
    if (!v.relation) return invalid(SOURCE_REQUIRED)
    const integration = (db().integrations.get(c.org.id) ?? []).find((i) => i.id === v.integrationId)
    if (!integration) return gone
    if (!RELATION_RE.test(v.relation) || !integration.relations.includes(v.relation)) return invalid(RELATION_NOT_ALLOWED)
    if (store(c).some((d) => d.ds.key === v.key)) return invalid(KEY_TAKEN)
    const hidden = [...new Set(v.hiddenRoles ?? [])]
    const now = nowIso()
    const d: MDataset = {
      ds: { id: nextId('ds'), key: v.key, label: v.label, integrationId: integration.id, relation: v.relation, namedQuery: null, hiddenRoles: hidden, storedTimezone: 'UTC' },
      fields: [], syncedAt: null, createdAt: now, updatedAt: now,
    }
    store(c).push(d)
    audit(c, actor, 'dataset.create', d.ds.id, { fields: ['key', 'label', 'integration', 'relation', ...(hidden.length ? ['hiddenRoles'] : [])] })
    return { ok: true, dataset: publicRow(c, d) }
  },
  async update(c, actor, id, patch: DatasetPatch) {
    const no = manage(c)
    if (no) return no
    const d = find(c, id)
    if (!d) return gone
    const plan = planDatasetPatch(d.ds, patch)
    if (!plan.ok) return invalid(plan.error)
    if (plan.changed.length === 0) return { ok: true, dataset: publicRow(c, d) }
    Object.assign(d.ds, structuredClone(plan.next))
    d.updatedAt = nowIso()
    audit(c, actor, 'dataset.update', id, { fields: plan.changed })
    return { ok: true, dataset: publicRow(c, d) }
  },
  async remove(c, actor, id) {
    const no = manage(c)
    if (no) return no
    const d = find(c, id)
    if (!d) return gone
    db().datasets.set(c.org.id, store(c).filter((x) => x !== d))
    audit(c, actor, 'dataset.delete', id, { fields: [], key: d.ds.key })
    return { ok: true }
  },
  async updateFields(c, actor, id, patches: FieldPatch[]) {
    const no = manage(c)
    if (no) return no
    const d = find(c, id)
    if (!d) return gone
    const plan = planFieldPatches(d.fields, patches)
    if (!plan.ok) return invalid(plan.error)
    if (plan.changedRows.length === 0) return { ok: true, dataset: publicRow(c, d) }
    d.fields = plan.fields
    d.updatedAt = nowIso()
    audit(c, actor, 'dataset.fields', id, { fields: plan.changed, columns: plan.changedRows.length })
    return { ok: true, dataset: publicRow(c, d) }
  },
  async syncFields(c, actor, id) {
    const no = manage(c)
    if (no) return no
    const d = find(c, id)
    if (!d) return gone
    const integration = (db().integrations.get(c.org.id) ?? []).find((i) => i.id === d.ds.integrationId)
    if (!integration) return gone
    // allowlist re-checked now, as pg does
    if (!d.ds.relation || !integration.relations.includes(d.ds.relation) || !parseRelation(d.ds.relation)) return invalid(RELATION_NOT_ALLOWED)
    const tried = await withRateLimit(`dataset.sync\n${c.org.id}\n${id}`, async (): Promise<Result<{ dataset: DatasetRow; summary: SyncSummary }>> => {
      // the mock connection fails for a database named "fail" (as the mock connection test does)
      if (!integration.managed && (!integration.hasCredentials || /fail/i.test(integration.database))) return invalid(CONNECTION_FAILURE.other)
      const source = db().datasetSource.get(d.ds.relation!)
      if (!source || source.length === 0) return invalid(SYNC_READ_FAILED)
      const plan = planSync(d.fields, source)
      d.fields = plan.fields
      d.syncedAt = d.updatedAt = nowIso()
      audit(c, actor, 'dataset.sync', id, { ...plan.summary })
      return { ok: true, dataset: publicRow(c, d), summary: plan.summary }
    })
    if (tried.limited) return { ok: false, code: 'rate_limited', error: syncLimited(tried.retryAfter) }
    return tried.result
  },
  async catalogue(c) {
    if (!can(c, 'dashboards.view')) return gone
    const datasets = [...store(c)].sort(labelOrder).flatMap((d) => catalogueOf(d.ds as StoredDataset, d.fields, who(c), sourceOf(c, d)) ?? [])
    return { ok: true, datasets: structuredClone(datasets) as CatalogueDataset[] }
  },
  async catalogueFor(c, id) {
    if (!can(c, 'dashboards.view')) return gone
    const d = find(c, id)
    const dataset = d && catalogueOf(d.ds, d.fields, who(c), sourceOf(c, d))
    return dataset ? { ok: true, dataset: structuredClone(dataset) } : gone
  },
}
