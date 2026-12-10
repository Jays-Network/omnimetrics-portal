// The values the LEGACY app_users.role column may still hold on a database that has not had migration 014's data step
// (or after its down file). The app must never read that column for access, so a login with any of them must still sign in.
// This is one of the very few places outside migrations and docs where the old role names may appear (the source scan
// in tests/no-legacy-roles.test.ts allows exactly this file).
export const LEGACY_ROLE_VALUES = ['admin', 'builder', 'viewer', 'user'] as const
