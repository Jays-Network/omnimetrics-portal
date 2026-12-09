import { capabilitiesFor, type OrgAccess, type Role } from '@omnimetrics/types'
import { mockPortal } from '@/lib/portal/mock'
import { db, resetMockAdmin } from '@/lib/portal/mock/admin-store'
import { datasetsContract } from './contract/datasets-contract'

const org = (slug: string, role: Role, isPlatform = false): OrgAccess => ({ org: { id: `mock-org-${slug}`, slug, name: slug, status: 'active' }, role, isPlatform, capabilities: capabilitiesFor(role, isPlatform) })

datasetsContract(
  'mock',
  async () => {
    resetMockAdmin()
    db().datasets.clear() // the contract starts with no datasets (the seeded one serves the builder screens)
    ;(globalThis as { __omniIntegrationTests?: Map<string, number[]> }).__omniIntegrationTests?.clear()
    return {
      portal: mockPortal,
      director: org('worldrisk', 'admin', true),
      orgAdmin: org('worldrisk', 'admin'),
      builder: org('worldrisk', 'builder'),
      viewer: org('worldrisk', 'viewer'),
      otherAdmin: org('adars', 'admin'),
      otherDirector: org('adars', 'admin', true),
      actor: { id: 'c-admin', username: 'contract.admin' },
      directorActor: { id: 'u-director', username: 'director' },
      host: 'db.mock-wr.internal',
      setIntegrationDisabled: async (id, disabled) => { for (const i of db().integrations.get('mock-org-worldrisk') ?? []) if (i.id === id) i.disabled = disabled },
      source: { set: (relation, columns) => void db().datasetSource.set(relation, columns) },
    }
  },
  async () => {},
)
