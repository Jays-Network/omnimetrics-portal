import type { DashVersion } from '@/lib/builder/model'
import type { SaveInput, SaveResult } from './mock/versions'
import type * as A from './mock/admin'
import type { DatasetsApi } from '@/lib/datasets/model'
import type { Result } from '@/lib/admin/types'
import type { PersonAccessView, PersonGrantsInput, TargetAccessView, TargetGrantsInput } from './grant-logic'
import type { GrantRow, ContentNode, ContentOp, ContentResult, DashboardView, Org, OrgAccess, Role } from '@omnimetrics/types'

/** Who is asking. Comes from the verified session (getCurrentUser), never from the browser. */
export interface PortalIdentity {
  id: string
  username: string
  /**
   * MOCK PORTAL ONLY (dev and tests): 'user' makes the mock treat this person as a plain User of the first organisation;
   * absent means the mock director. The pg portal ignores it: roles come from memberships, never from the login row.
   */
  mockRole?: Role
}

/** An organisation row for the director's Organisations screen. */
export interface OrgSummary extends Org {
  memberCount: number
  integrationCount: number
  dashboardCount: number
}

/** The mock's admin signatures, where an implementation may also answer asynchronously (pg does). */
export type Service<T> = {
  [K in keyof T]: T[K] extends (...args: infer P) => infer R ? (...args: P) => R | Promise<R> : Service<T[K]>
}

/**
 * The single data-access interface (docs/PLAN_BUILDER.md section C). M1 covers
 * organisations only; content, dashboards, integrations, settings and admin
 * join in M2 to M4. UI code calls getPortal(), never an implementation.
 * Every org-scoped method takes the verified access first. The pg implementation additionally
 * refuses any object that requireOrg() did not issue (lib/portal/pg/org.ts, type OrgCtx).
 */
export interface Portal {
  mode: 'mock' | 'pg'
  orgs: {
    /** Organisations this identity may enter, with role and capabilities. Empty = no access (fail closed). */
    listAccessible(who: PortalIdentity): Promise<OrgAccess[]>
    /** Every organisation with counts. Director only: callers must hold `orgs.manage`. */
    listAll(): Promise<OrgSummary[]>
  }
  content: {
    /** Live (not deleted) nodes of this organisation only. Needs `dashboards.view`. */
    tree(ctx: OrgAccess): Promise<ContentNode[]>
    /** One tree mutation; permission, depth and name rules are enforced here, not in the UI. */
    apply(ctx: OrgAccess, op: ContentOp): Promise<ContentResult>
  }
  /** M4 admin surface. Typed from the mock module; callers always `await`. */
  integrations: Service<typeof A.integrations>
  organisations: Service<typeof A.organisations>
  users: Service<typeof A.users>
  accounts: Service<typeof A.accounts>
  account: Service<typeof A.account>
  settings: Service<typeof A.settings>
  /** M5 stage 4b: datasets, their listed fields and rules, and the per-role catalogue. Generic: no source is named in code. */
  datasets: DatasetsApi
  /**
   * Who has access (grants by user id). Changes: Admins of the account and the developer only. `node` may also be read
   * by a User with an edit grant on it; `account` and `person` are not found for anyone else.
   */
  access: {
    node(ctx: OrgAccess, nodeId: string): Promise<Result<{ view: TargetAccessView }>>
    setNode(ctx: OrgAccess, actor: A.Actor, nodeId: string, input: TargetGrantsInput): Promise<Result<{ view: TargetAccessView }>>
    account(ctx: OrgAccess): Promise<Result<{ view: TargetAccessView }>>
    setAccount(ctx: OrgAccess, actor: A.Actor, input: TargetGrantsInput): Promise<Result<{ view: TargetAccessView }>>
    person(ctx: OrgAccess, userId: string): Promise<Result<{ view: PersonAccessView }>>
    setPerson(ctx: OrgAccess, actor: A.Actor, userId: string, input: PersonGrantsInput): Promise<Result<{ view: PersonAccessView }>>
  }
  dashboards: {
    /** A dashboard of this organisation, or null (also for ids of other organisations). */
    get(ctx: OrgAccess, nodeId: string): Promise<DashboardView | null>
    /** Version history (oldest first). Needs `dashboards.edit`; null for a dashboard of another organisation. */
    versions(ctx: OrgAccess, nodeId: string): Promise<DashVersion[] | null>
    /** Append a version (new spec, or a restore of an old one). Needs `dashboards.edit`; history is never rewritten. */
    saveVersion(ctx: OrgAccess, nodeId: string, input: SaveInput, author: string): Promise<SaveResult>
    /** Grants of one dashboard. Needs `dashboards.edit`; null for another organisation's id. */
    grants(ctx: OrgAccess, nodeId: string): Promise<GrantRow[] | null>
    /** Replace the direct grants (by username). Org admins and the director only. `actor` supplies the audit ip. */
    setGrants(ctx: OrgAccess, nodeId: string, rows: GrantRow[], actor?: A.Actor): Promise<{ ok: true; grants: GrantRow[] } | { ok: false; code: 'forbidden' | 'not_found' | 'invalid'; error: string }>
  }
}
