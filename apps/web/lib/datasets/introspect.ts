import postgres from 'postgres'
import { connectionOptions, type Target } from '@/lib/integrations/test-connection'
import { RELATION_RE, type FieldType, type SourceColumn } from './model'

/**
 * SERVER ONLY. Reading the COLUMN LIST of one relation: names and types from information_schema.columns, nothing else.
 * No row of data is ever selected. Same connection machinery as the connection test (decrypted or env: credential,
 * target guard, TLS exactly as ssl_mode, read-only, 5 s timeouts, one connection, no pool); the driver's own error
 * is never returned or logged (callers categorise by code).
 */

export interface RelationName { schema: string; name: string }

/** `name` (= public.name) or `schema.name`. Null for anything else. */
export function parseRelation(relation: string): RelationName | null {
  if (!RELATION_RE.test(relation)) return null
  const [a, b] = relation.split('.') as [string, string | undefined]
  return b === undefined ? { schema: 'public', name: a } : { schema: a, name: b }
}

/**
 * information_schema.columns data_type / udt_name -> the dataset field type. NO defaults by column name: the type
 * alone decides. uuid is text; every array type is `array` (treated like json); anything else is `unsupported`.
 */
export function mapType(dataType: string, udtName = ''): FieldType {
  switch (dataType) {
    case 'text': case 'character varying': case 'character': return 'text'
    case 'smallint': case 'integer': case 'bigint': case 'numeric': case 'real': case 'double precision': return 'number'
    case 'boolean': return 'boolean'
    case 'date': return 'date'
    case 'timestamp without time zone': case 'timestamp with time zone': return 'timestamp'
    case 'json': case 'jsonb': return 'json'
    case 'ARRAY': return 'array'
    case 'uuid': return 'text'
    case 'USER-DEFINED': return udtName === 'citext' ? 'text' : 'unsupported'
    default: return 'unsupported'
  }
}

export type ReadColumns = (target: Target, relation: RelationName) => Promise<SourceColumn[]>

const STATEMENT_MS = 5_000
const DEADLINE_MS = 12_000
const MAX_COLUMNS = 1600 // PostgreSQL's own limit per table

type Open = (options: postgres.Options<Record<string, never>>) => ReturnType<typeof postgres>

const coded = (code: string) => Object.assign(new Error(code), { code })

export const readColumnsPostgres = async (target: Target, relation: RelationName, open: Open = postgres as unknown as Open): Promise<SourceColumn[]> => {
  const base = connectionOptions(target)
  const sql = open({ ...base, connection: { ...base.connection, application_name: 'omnimetrics-field-sync', statement_timeout: STATEMENT_MS } } as postgres.Options<Record<string, never>>)
  let timer: NodeJS.Timeout | undefined
  try {
    const run = sql.begin('read only', async (tx) => tx<{ column_name: string; data_type: string; udt_name: string }[]>`
      SELECT column_name, data_type, udt_name
        FROM information_schema.columns
       WHERE table_schema = ${relation.schema} AND table_name = ${relation.name}
       ORDER BY ordinal_position
       LIMIT ${MAX_COLUMNS}`)
    run.catch(() => {}) // if the deadline wins, the late rejection is expected
    const rows = (await Promise.race([run, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(coded('CONNECT_TIMEOUT')), DEADLINE_MS)))])) as { column_name: string; data_type: string; udt_name: string }[]
    return rows.map((r) => ({ name: r.column_name, type: mapType(r.data_type, r.udt_name) }))
  } finally {
    clearTimeout(timer)
    await sql.end({ timeout: 1 }).catch(() => {})
  }
}

/** Replaceable in tests (no network), like `driver` in the connection test. */
export const columnsDriver: { read: ReadColumns } = { read: (t, r) => readColumnsPostgres(t, r) }
