import { DatasetsView } from '@/components/admin/datasets-view'
import { requireOrgPage } from '@/lib/portal/org'

// Organisation admins and the director (`datasets.manage`): everyone else gets the standard not-found (the API refuses them too).
export default async function DatasetsPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params
  const { access } = await requireOrgPage(orgSlug, 'datasets.manage')
  return <DatasetsView orgSlug={access.org.slug} orgName={access.org.name} />
}
