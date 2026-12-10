/** The role a person holds IN ONE ACCOUNT (app_memberships.role). There is no global role. */
export type Role = 'admin' | 'user'

export const ROLES: readonly Role[] = ['admin', 'user'] as const

/**
 * The authenticated user as exposed to the client (GET /api/auth/me).
 * There is NO global role: a person's role is per account (app_memberships) and is read by requireOrg.
 * The legacy app_users.role column is never read for access.
 * allowed_projects is always [] here: tracking scope is per organisation and is loaded on demand
 * from the tracking stage on (nothing reads this field today).
 */
export interface User {
  id: string
  username: string
  email: string
  allowed_projects: string[] | null
}

/**
 * Claims carried in the omnimetrics_token JWT. Identity only: is_active
 * and allowed_projects are always loaded from the database by requireAuth().
 */
export interface JWTPayload {
  sub: string
  iat?: number
  exp: number
  /** app_users.token_version at signing. Only present with SESSION_VERSION=1 (migration 012). */
  tv?: number
}
