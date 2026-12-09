import {
  BAD_INPUT, BAD_ZONE, CANNOT_LIST_MISSING, CANNOT_LIST_UNSUPPORTED, COLUMN_RE, DatasetPatchSchema, FieldPatchesSchema, NOT_AGGREGATABLE, UNKNOWN_COLUMN,
  isUsableType, isValidTimeZone,
  type CatalogueDataset, type CatalogueField, type DatasetPatch, type FieldPatch, type FieldRow, type FieldStatus, type FieldType, type RoleId, type SourceColumn, type SyncSummary,
} from './model'

// The pure rules of datasets, used by the mock AND by the pg repository, so both answer the same way.
// No database, no environment. Nothing here names a column or a rule of any particular data source.

/** A dataset field as stored (the director's choices plus what the source said at the last sync). */
export interface StoredField {
  column: string
  label: string
  type: FieldType
  aggregatable: boolean
  position: number
  hiddenRoles: RoleId[]
  listed: boolean
  sourceType: FieldType | null
  missing: boolean
}

export interface StoredDataset {
  id: string
  key: string
  label: string
  integrationId: string
  relation: string | null
  namedQuery: string | null
  hiddenRoles: RoleId[]
  storedTimezone: string
}

export type Plan<T> = ({ ok: true } & T) | { ok: false; error: string }

export const fieldStatus = (f: Pick<StoredField, 'type' | 'sourceType' | 'missing'>): FieldStatus => (f.missing ? 'missing' : f.sourceType !== null && f.sourceType !== f.type ? 'changed' : 'ok')

export const toFieldRow = (f: StoredField): FieldRow => ({
  column: f.column, label: f.label, type: f.type, aggregatable: f.aggregatable, position: f.position, hiddenRoles: [...f.hiddenRoles], listed: f.listed, sourceType: f.sourceType, status: fieldStatus(f),
})

export const sortFields = <T extends { position: number; column: string }>(fields: T[]): T[] =>
  [...fields].sort((a, b) => a.position - b.position || (a.column < b.column ? -1 : a.column > b.column ? 1 : 0))

/** "Source changed": a LISTED column that is gone from the source, or has another type there. */
export const isSourceChanged = (fields: readonly StoredField[]): boolean => fields.some((f) => f.listed && fieldStatus(f) !== 'ok')

const firstPath = (issues: { path: (string | number)[] }[]) => String(issues[0]?.path[0] ?? '')

export interface DatasetChange {
  next: { label: string; hiddenRoles: RoleId[]; storedTimezone: string }
  /** Names of the fields that changed. Never values. */
  changed: string[]
}

/** Validates a dataset patch against the dataset and its fields and returns the new values. */
export function planDatasetPatch(ds: StoredDataset, input: unknown): Plan<DatasetChange> {
  const parsed = DatasetPatchSchema.safeParse(input)
  if (!parsed.success) {
    const where = firstPath(parsed.error.issues)
    return { ok: false, error: where === 'storedTimezone' ? BAD_ZONE : BAD_INPUT }
  }
  const p: DatasetPatch = parsed.data
  const next = {
    label: p.label ?? ds.label,
    hiddenRoles: p.hiddenRoles ? [...new Set(p.hiddenRoles)] : ds.hiddenRoles,
    storedTimezone: p.storedTimezone ?? ds.storedTimezone,
  }
  if (p.storedTimezone !== undefined && !isValidTimeZone(p.storedTimezone)) return { ok: false, error: BAD_ZONE }
  const before: Record<string, unknown> = { label: ds.label, hiddenRoles: ds.hiddenRoles, storedTimezone: ds.storedTimezone }
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]))
  return { ok: true, next, changed }
}

// ------------------------------------------------------------------ field patches
export interface FieldChange { fields: StoredField[]; changedRows: StoredField[]; changed: string[] }

/** Applies the director's field edits to a copy of the fields. Refuses the whole batch on the first problem. */
export function planFieldPatches(fields: readonly StoredField[], input: unknown): Plan<FieldChange> {
  const parsed = FieldPatchesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: BAD_INPUT }
  const next = new Map(fields.map((f) => [f.column, { ...f, hiddenRoles: [...f.hiddenRoles] }]))
  const changedColumns = new Set<string>()
  const names = new Set<string>()
  for (const patch of parsed.data as FieldPatch[]) {
    const f = next.get(patch.column)
    if (!f || !COLUMN_RE.test(patch.column)) return { ok: false, error: UNKNOWN_COLUMN }
    if (patch.label !== undefined && patch.label !== f.label) { f.label = patch.label; names.add('label'); changedColumns.add(f.column) }
    if (patch.hiddenRoles !== undefined && JSON.stringify([...new Set(patch.hiddenRoles)].sort()) !== JSON.stringify([...f.hiddenRoles].sort())) { f.hiddenRoles = [...new Set(patch.hiddenRoles)]; names.add('hiddenRoles'); changedColumns.add(f.column) }
    if (patch.position !== undefined && patch.position !== f.position) { f.position = patch.position; names.add('position'); changedColumns.add(f.column) }
    if (patch.listed === false && f.listed) {
      f.listed = false; f.aggregatable = false; names.add('listed'); changedColumns.add(f.column)
    }
    if (patch.listed === true) {
      // Listing (again) takes the type the source reports now: this is how a changed type is accepted.
      if (f.missing) return { ok: false, error: CANNOT_LIST_MISSING }
      const type = f.sourceType ?? f.type
      if (type === 'unsupported') return { ok: false, error: CANNOT_LIST_UNSUPPORTED }
      if (type !== f.type) {
        f.type = type; if (type !== 'number') f.aggregatable = false; names.add('type'); changedColumns.add(f.column)
      }
      if (!f.listed) { f.listed = true; names.add('listed'); changedColumns.add(f.column) }
    }
    if (patch.aggregatable !== undefined && patch.aggregatable !== f.aggregatable) {
      if (patch.aggregatable && f.type !== 'number') return { ok: false, error: NOT_AGGREGATABLE }
      f.aggregatable = patch.aggregatable; names.add('aggregatable'); changedColumns.add(f.column)
    }
  }
  const all = [...next.values()]
  return { ok: true, fields: all, changedRows: all.filter((f) => changedColumns.has(f.column)), changed: [...names] }
}

// ------------------------------------------------------------------ sync
export interface SyncPlan { fields: StoredField[]; changedRows: StoredField[]; summary: SyncSummary }

/**
 * Merges the source's column list into the stored fields. NO defaults by column name: a new column arrives PROPOSED
 * (not listed, labelled with its own name, no role hidden from it); the director chooses. A column that is already
 * known keeps every choice of the director; only what the source said is updated. An unlisted column follows the
 * source's type; a LISTED one keeps the accepted type, so a change is visible until the director accepts it.
 */
export function planSync(fields: readonly StoredField[], source: readonly SourceColumn[]): SyncPlan {
  const byColumn = new Map(fields.map((f) => [f.column, { ...f, hiddenRoles: [...f.hiddenRoles] }]))
  const seen = new Set<string>()
  const changedRows = new Set<string>()
  let added = 0
  let skipped = 0
  let position = fields.reduce((m, f) => Math.max(m, f.position), -1) + 1
  for (const col of source) {
    // A name the dataset cannot store (or use) is left out of the proposal. It stays unusable.
    if (!COLUMN_RE.test(col.name) || seen.has(col.name)) { skipped++; continue }
    seen.add(col.name)
    const f = byColumn.get(col.name)
    if (!f) {
      byColumn.set(col.name, { column: col.name, label: col.name, type: col.type, aggregatable: false, position: position++, hiddenRoles: [], listed: false, sourceType: col.type, missing: false })
      changedRows.add(col.name)
      added++
      continue
    }
    const before = JSON.stringify(f)
    f.sourceType = col.type
    f.missing = false
    if (!f.listed) { f.type = col.type; if (col.type !== 'number') f.aggregatable = false }
    if (JSON.stringify(f) !== before) changedRows.add(col.name)
  }
  for (const f of byColumn.values()) {
    if (!seen.has(f.column) && !f.missing) { f.missing = true; changedRows.add(f.column) }
  }
  const all = [...byColumn.values()]
  return {
    fields: all,
    changedRows: all.filter((f) => changedRows.has(f.column)),
    summary: { added, missing: all.filter((f) => f.missing && changedRows.has(f.column)).length, changed: all.filter((f) => f.listed && fieldStatus(f) === 'changed' && changedRows.has(f.column)).length, skipped },
  }
}

// ------------------------------------------------------------------ catalogue
export const visibleTo = (hidden: readonly RoleId[], who: { role: RoleId; isPlatform: boolean }): boolean => who.isPlatform || !hidden.includes(who.role)

/**
 * The listed fields of a dataset that THIS role may use, or null (hidden, or its relation is no longer allowed, or its integration
 * is disabled: the caller answers exactly as for a dataset that does not exist). json, array and unsupported columns never appear, nor does anything missing or changed at the source.
 * The director is never hidden from.
 */
export function catalogueOf(
  ds: StoredDataset, fields: readonly StoredField[], who: { role: RoleId; isPlatform: boolean }, source: { active: boolean; allowlist: readonly string[] },
): CatalogueDataset | null {
  if (!ds.relation || ds.namedQuery !== null) return null
  // fail closed, for every role (the director too): the relation must be an EXACT entry of its integration's allowlist, and the integration active
  // (`source` is required: no caller may skip the allowlist and status check)
  if ((!source.active || !source.allowlist.includes(ds.relation))) return null
  if (!visibleTo(ds.hiddenRoles, who)) return null
  const out: CatalogueField[] = []
  for (const f of sortFields([...fields])) {
    if (!f.listed || fieldStatus(f) !== 'ok' || !isUsableType(f.type) || !visibleTo(f.hiddenRoles, who)) continue
    out.push({ id: f.column, label: f.label, type: f.type, aggregatable: f.aggregatable && f.type === 'number' })
  }
  return { id: ds.id, key: ds.key, label: ds.label, fields: out }
}
