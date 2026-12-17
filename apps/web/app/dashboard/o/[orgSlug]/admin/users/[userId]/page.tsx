import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AccessPanel } from '@/components/access/access-panel'
import { PageFrame } from '@/components/admin/ui'
import { GlassPanel } from '@/components/fx/glass-panel'
import { requireOrgPage } from '@/lib/portal/org'

// One person's access. Admins and the developer only; a non-member is not found.
export default async function PersonAccessPage({ params }: { params: Promise<{ orgSlug: string; userId: string }> }) {
  const { orgSlug, userId } = await params
  const { portal, access } = await requireOrgPage(orgSlug, 'admin.view')
  const person = await portal.access.person(access, userId)
  if (!person.ok) notFound()
  return (
    <PageFrame
      title={`Access: ${person.view.username}`}
      description={`What ${person.view.username} may open and edit in ${access.org.name}.`}
      actions={<Link href={`/dashboard/o/${encodeURIComponent(access.org.slug)}/admin/users`} className="text-sm text-brand-accent underline-offset-2 hover:underline">Back to users</Link>}
    >
      <GlassPanel tone="data" className="max-w-3xl p-3">
        <AccessPanel orgSlug={access.org.slug} target={{ type: 'person', userId }} />
      </GlassPanel>
    </PageFrame>
  )
}
