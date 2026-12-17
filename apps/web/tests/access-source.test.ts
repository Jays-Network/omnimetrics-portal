// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Stage 5c files never read the retired tracking-scope sources (DECISIONS U7). Legacy role names are covered for the
// whole app by tests/no-legacy-roles.test.ts.
const FILES = [
  'lib/portal/access-rule.ts',
  'lib/portal/grant-logic.ts',
  'lib/portal/access-panel.ts',
  'lib/portal/pg/access.ts',
  'lib/portal/pg/grants.ts',
  'lib/portal/pg/grant-store.ts',
  'lib/portal/pg/content.ts',
  'lib/portal/pg/dashboards.ts',
  'lib/portal/mock/access.ts',
  'lib/portal/mock/grants.ts',
  'components/access/access-panel.tsx',
  'app/api/portal/o/[orgSlug]/access/account/route.ts',
  'app/api/portal/o/[orgSlug]/access/nodes/[nodeId]/route.ts',
  'app/api/portal/o/[orgSlug]/access/users/[userId]/route.ts',
  'app/api/portal/o/[orgSlug]/dashboards/[nodeId]/grants/route.ts',
  'app/dashboard/o/[orgSlug]/admin/users/[userId]/page.tsx',
]

describe('access code', () => {
  it.each(FILES)('%s never mentions app_user_projects or allowed_projects', (file) => {
    expect(readFileSync(path.resolve(__dirname, '..', file), 'utf8')).not.toMatch(/app_user_projects|allowed_projects/)
  })
})
