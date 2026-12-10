import { notFound } from 'next/navigation'
import { PORTAL_TIMEZONE } from '@omnimetrics/types'
import { LazyBuilder } from '@/components/builder/builder-loader'
import { CatalogueProvider } from '@/components/builder/catalogue-context'
import { normalizeSpec } from '@/lib/builder/model'
import { canEditDashboard } from '@/lib/builder/settings'
import { canSeeTerminal } from '@/lib/builder/terminal'
import { requireOrgPage } from '@/lib/portal/org'

// Builder (M3 on mock). Server-enforced: needs edit access on THIS dashboard (an Admin, or an edit grant on it or above it;
// 404 otherwise, existence not confirmed), and the node must belong to THIS organisation. A read-only dashboard is closed to
// Users here too (org admins and the director keep access). The builder bundle is lazy, so read-only people never download it.
// The SQL terminal is passed only to the director (R7): for everyone else it is absent, not disabled.
export default async function EditDashboardPage({ params }: { params: Promise<{ orgSlug: string; nodeId: string }> }) {
  const { orgSlug, nodeId } = await params
  const { portal, access } = await requireOrgPage(orgSlug, 'dashboards.view')
  const view = await portal.dashboards.get(access, nodeId)
  if (!view || view.yourAccess === 'view' || !canEditDashboard(access, normalizeSpec(view.spec).settings)) notFound()
  const versions = await portal.dashboards.versions(access, nodeId)
  if (!versions) notFound()
  // The builder's field list: only the datasets and listed fields THIS role may use (hidden means gone), loaded on the server.
  const catalogue = await portal.datasets.catalogue(access)
  return (
    <CatalogueProvider datasets={catalogue.ok ? catalogue.datasets : []}>
    <LazyBuilder
      orgSlug={access.org.slug}
      nodeId={nodeId}
      orgName={access.org.name}
      dashboardName={view.node.name}
      initialVersions={versions}
      showTerminal={canSeeTerminal(access.capabilities)}
      isAdmin={access.isPlatform || access.role === 'admin'}
      canDelete={access.isPlatform || access.role === 'admin' || view.yourAccess === 'edit'}
      systemTz={process.env.PORTAL_TIMEZONE || PORTAL_TIMEZONE}
    />
    </CatalogueProvider>
  )
}
