import type { Role } from '@omnimetrics/types'
import type { AllowedHost, AuditEntry, IntegrationRow, SessionRow } from '@/lib/admin/types'
import type { PartialSettings } from '@/lib/settings/model'
import type { StoredDataset, StoredField } from '@/lib/datasets/logic'
import type { SourceColumn } from '@/lib/datasets/model'

// MOCK admin data (M4): in memory on globalThis, keyed by organisation id. Nothing is stored or sent anywhere.
// Obviously fake names. The credentials vault is private to this module's service and never read by a response builder.
export interface MOrg { id: string; slug: string; name: string; status: 'active' | 'suspended' | 'archived'; dashboards: number }
export interface MUser { id: string; username: string; email: string; isPlatform: boolean }
export interface MMember { userId: string; orgId: string; role: Role; active: boolean; folders: string[] | null }

/** A mock dataset: the stored rows exactly as pg keeps them (datasets/logic.ts is shared), plus the three timestamps. */
export interface MDataset { ds: StoredDataset; fields: StoredField[]; syncedAt: string | null; createdAt: string; updatedAt: string }

export interface AdminDB {
  orgs: MOrg[]
  users: MUser[]
  members: MMember[]
  integrations: Map<string, IntegrationRow[]> // by org id
  vault: Map<string, string> // `${orgId}:${integrationId}` -> secret. WRITE-ONLY from the outside.
  hosts: AllowedHost[]
  audit: AuditEntry[]
  sessions: SessionRow[]
  /** Fake passwords the mock itself issued (and their replacements). Nothing here can sign in anywhere. */
  passwords: Map<string, string>
  tests: Map<string, number[]> // rate limit: `${orgId}:${actor}` -> timestamps
  settings: { system: PartialSettings; org: Map<string, PartialSettings>; user: Map<string, PartialSettings> }
  /** Datasets by organisation id. */
  datasets: Map<string, MDataset[]>
  /** What a mock "source" reports for a relation (column names and types only), by relation. */
  datasetSource: Map<string, SourceColumn[]>
  seq: number
}

export const FOLDERS: Record<string, string[]> = {
  worldrisk: ['Mock Fleet North', 'Mock Fleet South', 'Mock Cross-border', 'Mock Depot Yard'],
  adars: ['Mock Rail Line 1', 'Mock Rail Line 2', 'Mock Terminal'],
}

/** The mock member the preview acts as. Starts with no grants. */
export const MOCK_YOU = 'u-you'

const iso = (m: number) => new Date(Date.UTC(2026, 10, 23, 8, 0) - m * 60_000).toISOString()

export const LOCAL_ROW: Omit<IntegrationRow, 'lastTest'> = {
  id: 'managed-local', name: 'Local database (read-only)', kind: 'postgres', host: 'localhost', port: 5432, database: 'jaysnet_data',
  relations: ['public'], sslMode: 'disable', status: 'managed', managed: true, hasCredentials: false, keyId: null, rotatedAt: null, usedBy: 5,
}

function seed(): AdminDB {
  const orgs: MOrg[] = [
    { id: 'mock-org-worldrisk', slug: 'worldrisk', name: 'WorldRisk', status: 'active', dashboards: 8 },
    { id: 'mock-org-adars', slug: 'adars', name: 'ADARS', status: 'active', dashboards: 3 },
  ]
  const users: MUser[] = [
    { id: 'u-director', username: 'director', email: 'director@mock.invalid', isPlatform: true },
    { id: 'u-maria', username: 'maria.mock', email: 'maria@mock.invalid', isPlatform: false },
    { id: 'u-sam', username: 'sam.mock', email: 'sam@mock.invalid', isPlatform: false },
    { id: 'u-lee', username: 'lee.mock', email: 'lee@mock.invalid', isPlatform: false },
    { id: 'u-ana', username: 'ana.mock', email: 'ana@mock.invalid', isPlatform: false },
    { id: 'u-tom', username: 'tom.mock', email: 'tom@mock.invalid', isPlatform: false },
    // The preview identity: "Preview as user" and a mock User sign-in act as this member (mock/access.ts).
    { id: MOCK_YOU, username: 'you', email: 'you@mock.invalid', isPlatform: false },
  ]
  const wr = 'mock-org-worldrisk', ad = 'mock-org-adars'
  const members: MMember[] = [
    { userId: 'u-maria', orgId: wr, role: 'user', active: true, folders: ['Mock Fleet North'] },
    { userId: 'u-sam', orgId: wr, role: 'user', active: true, folders: ['Mock Fleet North', 'Mock Cross-border'] },
    { userId: 'u-lee', orgId: wr, role: 'user', active: true, folders: ['Mock Fleet South'] },
    { userId: MOCK_YOU, orgId: wr, role: 'user', active: true, folders: [] },
    { userId: 'u-maria', orgId: ad, role: 'admin', active: true, folders: null },
    { userId: 'u-ana', orgId: ad, role: 'user', active: true, folders: ['Mock Rail Line 1'] },
    { userId: 'u-tom', orgId: ad, role: 'user', active: false, folders: ['Mock Terminal'] },
    { userId: MOCK_YOU, orgId: ad, role: 'user', active: true, folders: [] },
  ]
  const hosts: AllowedHost[] = [
    { id: 'h1', host: 'localhost', portMin: 5432, portMax: 5432 },
    { id: 'h2', host: 'db.mock-wr.internal', portMin: 5432, portMax: 5439 },
    { id: 'h3', host: 'warehouse.mock-adars.internal', portMin: 5432, portMax: 5432 },
  ]
  const integrations = new Map<string, IntegrationRow[]>()
  const vault = new Map<string, string>()
  integrations.set(wr, [
    { ...LOCAL_ROW, lastTest: { ok: true, at: iso(90), message: 'Connected (mock).' } },
    { id: 'int-wr-1', name: 'WorldRisk warehouse', kind: 'postgres', host: 'db.mock-wr.internal', port: 5432, database: 'wr_reporting', relations: ['reporting.mock_units'], sslMode: 'verify-full', status: 'ok', managed: false, hasCredentials: true, keyId: 'k1', rotatedAt: iso(60 * 24 * 12), usedBy: 2, lastTest: { ok: true, at: iso(300), message: 'Connected (mock).' } },
  ])
  vault.set(`${wr}:int-wr-1`, 'seed-secret-not-a-real-password')
  integrations.set(ad, [{ ...LOCAL_ROW, lastTest: null }])
  const sessions: SessionRow[] = [
    { id: 's-dir-1', userId: 'u-director', device: 'Chrome on Linux (this browser)', ip: '10.0.0.x', startedAt: iso(120), lastSeenAt: iso(1), current: true },
    { id: 's-dir-2', userId: 'u-director', device: 'Safari on iPhone', ip: '10.0.1.x', startedAt: iso(60 * 30), lastSeenAt: iso(60 * 5), current: false },
    { id: 's-sam-1', userId: 'u-sam', device: 'Firefox on Windows', ip: '10.0.2.x', startedAt: iso(300), lastSeenAt: iso(20), current: false },
    { id: 's-sam-2', userId: 'u-sam', device: 'Edge on Windows', ip: '10.0.2.x', startedAt: iso(60 * 50), lastSeenAt: iso(60 * 26), current: false },
    { id: 's-maria-1', userId: 'u-maria', device: 'Chrome on macOS', ip: '10.0.3.x', startedAt: iso(500), lastSeenAt: iso(45), current: false },
    { id: 's-ana-1', userId: 'u-ana', device: 'Chrome on Android', ip: '10.0.4.x', startedAt: iso(900), lastSeenAt: iso(200), current: false },
  ]
  const f = (column: string, label: string, type: StoredField['type'], position: number, aggregatable = false): StoredField =>
    ({ column, label, type, aggregatable, position, hiddenRoles: [], listed: true, sourceType: type, missing: false })
  const mockUnits: MDataset = {
    ds: { id: 'ds-mock-units', key: 'mock_units', label: 'Units (mock)', integrationId: 'int-wr-1', relation: 'reporting.mock_units', namedQuery: null, hiddenRoles: [], storedTimezone: 'UTC' },
    fields: [
      f('event_time', 'Event time', 'date', 0), f('unit_group', 'Unit group', 'text', 1), f('country', 'Country', 'text', 2), f('status', 'Status', 'text', 3), f('unit_id', 'Unit', 'text', 4),
      f('trips', 'Trips', 'number', 5, true), f('distance_km', 'Distance (km)', 'number', 6, true), f('dwell_hours', 'Dwell time (hours)', 'number', 7, true),
    ],
    syncedAt: iso(60), createdAt: iso(60 * 24), updatedAt: iso(60),
  }
  const datasets = new Map<string, MDataset[]>([[wr, [mockUnits]]])
  const datasetSource = new Map<string, SourceColumn[]>([[
    'reporting.mock_units',
    [...mockUnits.fields.map((x) => ({ name: x.column, type: x.type })), { name: 'notes_json', type: 'json' }, { name: 'labels', type: 'array' }, { name: 'signal_blob', type: 'unsupported' }],
  ]])
  return { orgs, users, members, integrations, vault, hosts, audit: [], sessions, passwords: new Map(), tests: new Map(), settings: { system: {}, org: new Map(), user: new Map() }, datasets, datasetSource, seq: 100 }
}

const g = globalThis as unknown as { __omniMockAdmin?: AdminDB }
export const db = (): AdminDB => (g.__omniMockAdmin ??= seed())
export const resetMockAdmin = () => { g.__omniMockAdmin = undefined }
export const nextId = (p: string) => `${p}-${++db().seq}`

/** Injectable clock so tests can step through the 5-per-minute window. */
export const clock = { now: () => Date.now() }
