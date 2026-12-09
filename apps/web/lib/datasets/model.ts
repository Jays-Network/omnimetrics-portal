import { z } from 'zod'
import type { OrgAccess as Ctx } from '@omnimetrics/types'
import type { Actor } from '@/lib/portal/mock/admin' // type only
import type { Result } from '@/lib/admin/types'

// Datasets, generic. Client-safe: nothing here names a table, column, client or rule of any one data source.
// A dataset is DATA the director chose: which relation of an integration, which of its columns to list,
// their labels and visibility per role, and the rules (scope column, exclusions, stored time zone).
// No SQL text is stored or accepted anywhere in this module.

export const FIELD_TYPES = ['text', 'number', 'boolean', 'date', 'timestamp', 'json', 'array', 'unsupported'] as const
export type FieldType = (typeof FIELD_TYPES)[number]
/** What a builder or viewer may ever select, filter or group by. json and array are display-only for the director. */
export const USABLE_TYPES = ['text', 'number', 'boolean', 'date', 'timestamp'] as const
export type UsableType = (typeof USABLE_TYPES)[number]
export const isUsableType = (t: string): t is UsableType => (USABLE_TYPES as readonly string[]).includes(t)

export const ROLE_IDS = ['admin', 'builder', 'viewer'] as const
export type RoleId = (typeof ROLE_IDS)[number]

export const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/
export const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/
/** `name` or `schema.name`; the integration's allowlist must carry the same string. */
export const RELATION_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$/

export const MAX_RULES = 20
export const MAX_RULE_VALUES = 200
export const MAX_RULE_VALUE_LENGTH = 200
export const MAX_FIELD_PATCHES = 500

// ------------------------------------------------------------------ rules (data only)
export const RowRuleSchema = z
  .object({
    column: z.string().max(63).regex(COLUMN_RE),
    op: z.enum(['in', 'not_in']),
    /** Plain values, only ever data. An empty list would match nothing (or everything), so it is refused. */
    values: z.array(z.string().trim().min(1).max(MAX_RULE_VALUE_LENGTH)).min(1).max(MAX_RULE_VALUES),
    ci: z.boolean(),
  })
  .strict()
export type RowRule = z.infer<typeof RowRuleSchema>
export const RowRulesSchema = z.array(RowRuleSchema).max(MAX_RULES)

export const DEFAULT_TIMEZONE = 'UTC'
let zones: Set<string> | undefined
/** A valid IANA zone: Intl.supportedValuesOf('timeZone') plus UTC. Case-sensitive. */
export function isValidTimeZone(zone: string): boolean {
  zones ??= new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])
  return zones.has(zone)
}

// ------------------------------------------------------------------ inputs
export const DatasetCreateSchema = z
  .object({
    key: z.string().regex(KEY_RE, 'Lower-case letters, digits and _, starting with a letter (max 63).'),
    label: z.string().trim().min(1).max(120),
    integrationId: z.string().min(1).max(40),
    /** A relation of the integration's allowlist, written exactly as listed there. */
    relation: z.string().max(130).optional(),
    /** Named queries are not built yet: a value here is refused with a clear message. */
    namedQuery: z.string().max(80).optional(),
    hiddenRoles: z.array(z.enum(ROLE_IDS)).max(3).optional(),
  })
  .strict()
export type DatasetCreate = z.infer<typeof DatasetCreateSchema>

export const DatasetPatchSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    hiddenRoles: z.array(z.enum(ROLE_IDS)).max(3).optional(),
    scopeColumn: z.string().max(63).nullable().optional(),
    rowRules: RowRulesSchema.optional(),
    storedTimezone: z.string().min(1).max(64).optional(),
  })
  .strict()
export type DatasetPatch = z.infer<typeof DatasetPatchSchema>

export const FieldPatchSchema = z
  .object({
    column: z.string().max(63),
    label: z.string().trim().min(1).max(120).optional(),
    aggregatable: z.boolean().optional(),
    hiddenRoles: z.array(z.enum(ROLE_IDS)).max(3).optional(),
    position: z.number().int().min(0).max(10_000).optional(),
    listed: z.boolean().optional(),
  })
  .strict()
export type FieldPatch = z.infer<typeof FieldPatchSchema>
export const FieldPatchesSchema = z.array(FieldPatchSchema).min(1).max(MAX_FIELD_PATCHES)

// ------------------------------------------------------------------ what is returned
export type FieldStatus = 'ok' | 'missing' | 'changed'

/** One column of a dataset as the director sees it (everything, listed or not). Untrusted text: render as text. */
export interface FieldRow {
  column: string
  label: string
  type: FieldType
  aggregatable: boolean
  position: number
  hiddenRoles: RoleId[]
  listed: boolean
  /** The type the source reported at the last sync (null = never synced). */
  sourceType: FieldType | null
  status: FieldStatus
}

export interface DatasetRow {
  id: string
  key: string
  label: string
  integrationId: string
  integrationName: string
  relation: string | null
  namedQuery: string | null
  hiddenRoles: RoleId[]
  scopeColumn: string | null
  rowRules: RowRule[]
  storedTimezone: string
  /** A LISTED field is missing from the source or has another type there. */
  sourceChanged: boolean
  syncedAt: string | null
  createdAt: string
  updatedAt: string
  fields: FieldRow[]
}

/** One field as a builder or viewer may see it. */
export interface CatalogueField { id: string; label: string; type: UsableType; aggregatable: boolean }
export interface CatalogueDataset { id: string; key: string; label: string; fields: CatalogueField[] }

/** What the source reported for one column (names and types only; never a row of data). */
export interface SourceColumn { name: string; type: FieldType }

export interface SyncSummary { added: number; missing: number; changed: number; skipped: number }

export interface IntegrationOption { id: string; name: string; relations: string[]; managed: boolean }

/** The one list of functions. The mock and pg implement exactly this; the contract suite runs both. */
export interface DatasetsApi {
  list(ctx: Ctx): Promise<Result<{ datasets: DatasetRow[] }>>
  get(ctx: Ctx, id: string): Promise<Result<{ dataset: DatasetRow }>>
  create(ctx: Ctx, actor: Actor, input: DatasetCreate): Promise<Result<{ dataset: DatasetRow }>>
  update(ctx: Ctx, actor: Actor, id: string, patch: DatasetPatch): Promise<Result<{ dataset: DatasetRow }>>
  remove(ctx: Ctx, actor: Actor, id: string): Promise<Result>
  updateFields(ctx: Ctx, actor: Actor, id: string, patches: FieldPatch[]): Promise<Result<{ dataset: DatasetRow }>>
  syncFields(ctx: Ctx, actor: Actor, id: string): Promise<Result<{ dataset: DatasetRow; summary: SyncSummary }>>
  /** Every dataset the caller's role may use, with only the listed fields that role may see. */
  catalogue(ctx: Ctx): Promise<Result<{ datasets: CatalogueDataset[] }>>
  /** One dataset. A hidden dataset answers exactly like one that does not exist. */
  catalogueFor(ctx: Ctx, datasetId: string): Promise<Result<{ dataset: CatalogueDataset }>>
}

// ------------------------------------------------------------------ messages (shared by the mock and pg)
export const NOT_FOUND = 'Not found'
export const NAMED_QUERY_UNAVAILABLE = 'Named queries are not available yet.'
export const SOURCE_REQUIRED = 'Choose a relation from the connection.'
export const RELATION_NOT_ALLOWED = 'That relation is not on the connection’s list. Add it to the connection first, written exactly the same.'
export const INTEGRATION_DISABLED = 'That connection is disabled.'
export const KEY_TAKEN = 'Another dataset already uses that key.'
export const BAD_INPUT = 'Check the dataset details.'
export const BAD_RULES = 'Check the rules: each one needs a listed text column and 1 to 200 values (at most 20 rules).'
export const BAD_COLUMN = 'Choose a listed text column.'
export const BAD_ZONE = 'Choose a valid time zone.'
export const UNKNOWN_COLUMN = 'That column is not part of this dataset.'
export const CANNOT_LIST_UNSUPPORTED = 'This column type is not supported, so it cannot be listed.'
export const CANNOT_LIST_MISSING = 'This column is no longer in the source, so it cannot be listed.'
export const NOT_AGGREGATABLE = 'Only a number column can be aggregated.'
export const USED_BY_RULE = 'A rule or the scope column uses this column. Change the rules first.'
export const syncLimited = (seconds: number) => `Too many syncs. Try again in ${seconds} seconds.`
export const SYNC_READ_FAILED = 'The column list could not be read from the source.'
