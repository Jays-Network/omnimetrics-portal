import { capabilitiesFor, type OrgAccess, type Role } from '@omnimetrics/types'
import { mockPortal } from '@/lib/portal/mock'
import { db, resetMockAdmin } from '@/lib/portal/mock/admin-store'
import { resetMockContent } from '@/lib/portal/mock/content'
import { resetMockGrants, writeMockGrants } from '@/lib/portal/mock/grants'
import { resetMockVersions } from '@/lib/portal/mock/versions'
import { adminContract } from './contract/admin-contract'
import { portalContract } from './contract/portal-contract'

const org = (slug: string, role: Role, isPlatform = false): OrgAccess => ({
  org: { id: `mock-org-${slug}`, slug, name: slug, status: 'active' },
  role,
  isPlatform,
  capabilities: capabilitiesFor(role, isPlatform),
})

const ANALYST = 'mock.analyst9'

portalContract(
  'mock',
  async () => {
    resetMockAdmin()
    resetMockContent()
    resetMockVersions()
    resetMockGrants()
    // Real mock members, so the same grants as pg: the editor and the reader are two different Users.
    for (const [id, username] of [['c-editor', 'contract.editor'], ['c-reader', 'contract.reader'], ['c-analyst', ANALYST]] as const) {
      db().users.push({ id, username, email: `${id}@contract.invalid`, isPlatform: false })
      db().members.push({ userId: id, orgId: 'mock-org-worldrisk', role: 'user', active: true, folders: [] })
    }
    const editor = { ...org('worldrisk', 'user'), mockUserId: 'c-editor' }
    const reader = { ...org('worldrisk', 'user'), mockUserId: 'c-reader' }
    return {
      portal: mockPortal,
      director: org('worldrisk', 'admin', true),
      orgAdmin: org('worldrisk', 'admin'),
      editor,
      reader,
      other: org('adars', 'admin'),
      analyst: ANALYST,
      grantBaseline: async () => {
        writeMockGrants(editor, [
          { userId: 'c-editor', nodeId: null, from: null, to: 'edit' },
          { userId: 'c-reader', nodeId: null, from: null, to: 'view' },
        ])
      },
    }
  },
  async () => {},
)

adminContract(
  'mock',
  async () => {
    resetMockAdmin()
    const person = (key: string, slug?: 'worldrisk' | 'adars', role: Role = 'user') => {
      const p = { id: `c-${key}`, username: `contract.${key}` }
      db().users.push({ ...p, email: `${key}@contract.invalid`, isPlatform: false })
      if (slug) db().members.push({ userId: p.id, orgId: `mock-org-${slug}`, role, active: true, folders: role === 'admin' ? null : [] })
      return p
    }
    const people = {
      director: { id: 'u-director', username: 'director' },
      orgAdmin: person('admin', 'worldrisk', 'admin'),
      user: person('user', 'worldrisk', 'user'),
      user2: person('user2', 'worldrisk', 'user'),
      other: person('other', 'adars', 'admin'),
    }
    const linkable = person('linkable')
    return {
      portal: mockPortal,
      director: org('worldrisk', 'admin', true),
      directorB: org('adars', 'admin', true),
      orgAdmin: org('worldrisk', 'admin'),
      user: org('worldrisk', 'user'),
      user2: org('worldrisk', 'user'),
      other: org('adars', 'admin'),
      people,
      linkable,
      joinA: async (who) => {
        db().members.push({ userId: who.id, orgId: 'mock-org-worldrisk', role: 'user', active: true, folders: [] })
      },
      tag: 'mock',
      audit: async () => db().audit.map((e) => ({ action: e.action, orgId: e.orgId, userId: Object.values(people).find((p) => p.username === e.actor)?.id ?? null, detail: e.detail })),
    }
  },
  async () => {},
)
