# Plan: accounts, roles and permissions (M5 stage 5a, design only)

Status: DECIDED by Jay 2026-12-09 (answers in section J; the CMS in section K and sections L to N, added after his rulings V1 to V6, are a design for his review). Written 2026-12-09. STAGE 5b CODE WRITTEN 2026-12-09 (roles Admin/User, grant levels view/edit, migration 014 + down, tests; not committed, no database test run by Claude; Jay runs them). STAGE 5c CODE WRITTEN 2026-12-10 (grant screens and APIs, shared access rule, mock grants; no migration; not committed, no database test run by Claude; DECISIONS Y1 to Y5). STAGE 5d CODE WRITTEN 2026-12-17 (migration 015 + down, tests; with it the 5c fix: promotion deletes grants; not committed, not applied, no database test run by Claude; DECISIONS Z1 to Z3). Stages 5e and later: nothing built. Implements Jay's rulings of 2026-12-09 exactly (section 0). Supersedes the role and grant parts of PLAN_BUILDER section 3.1 and DECISIONS "M5 access rules" where they differ; DECISIONS holds U1 to U7 and V1 to V6 (R6: none of this changes a tracking number).
Words: **account** = what the code and database call an organisation (`app_orgs`, `orgId`); it stays the general word in code and on the Users and Access screens. In the CMS (V4): **Customer** = a top account, **Sub-account** = its child.

## 0. The rulings, in one place
1. Roles: **Admin** and **User** only. "Builder" goes (an Admin builds). A User is read-only.
2. One **top account** has several **sub-accounts**, one level only. The top account has full control of its sub-accounts as if they were its own: content, users, permissions, connections, datasets.
3. Each account has its own users. An account's Admin sees and controls everything in that account.
4. One login (same email) can be in several accounts with a separate role in each, and switch between them. Access is only what that account gave. (Mike: Admin on A, User on B: edits on A only.)
5. The **developer** (platform admin, `is_platform_admin`, today "director") sees and can do everything in every account.
6. Dashboards and files are permission based. A User sees only what they were given. Access to a file or folder is given "as Admin" (can edit) or "as User" (can view). Admins have everything in their account.
7. Existing builders become Users (never promoted automatically); viewers become Users. Jay promotes by hand.
8. Clients plug in their own connections (their Admin does it). A client Admin may add a host only if it is on the public internet; private or reserved ranges need the developer's approval.
9. Kept: a User only runs a dashboard exactly as saved; what a client can read is decided by the connection's database login.
10. **V1.** Tree depth stays. Each client has its OWN top account, a **customer**, with optional sub-accounts (one level). Customers are managed by Jay (the developer) or by **customer managers**, people under him with extra rights to manage customers.
11. **V2.** No billing for now: no plans, quotas, ledger, invoices, auto-blocking. Only a "Later: billing" note (N). The sub-account cap (25) stays purely as a safety limit.
12. **V3.** Impersonation ("log in as"): developer only for now (section M).
13. **V4.** Wording: CMS says **Customers** and **Sub-accounts**; "Account" stays general in code and on Users/Access. Q6 is amended (J).
14. **V5.** Reference model: a Wialon-style CMS (account tree, one user in several accounts, status lifecycle, audit, impersonation). Take what fits, ignore billing (table in N).
15. **V6.** **Customer manager**: a login flagged by the developer; may create a customer (becomes its first Admin); otherwise exactly an ordinary Admin where they hold an Admin membership; nothing platform-wide (section L).

## What I did not verify (read this first)
- I ran nothing: no database connection, no test, no build, no migration. `.env*` not read, port 3001 not touched. Everything below is from reading the files; the claims about how PostgreSQL and Node behave are from knowledge, not from running them, and each is listed as a test in section H.
- I do not know what is in the real databases (nothing is applied there). The count of builders, viewers, grants and datasets that migration 014 would convert is unknown until Jay runs it; the migration prints it.
- PLAN_BUILDER and PLAN_DATA were read by section, not whole (token rule). `db/test/smoke_m5.sql.example` and `setup_test_db.sql.example` I read only by header, structure and search, not line by line. The mock layer (`lib/portal/mock/*`), the route handlers under `app/api` and the components were read by search for role handling, not in full. If a role check hides in code I did not search for (`rg "role"` plus the lists in section A found the ones below), the matrix test in section H is what would catch it.
- `lib/queries/filters.ts:106,114` still reads `user.role` (Phase 2 query filters). A search of `apps/web` (ts/tsx) finds it imported only by `tests/filters.test.ts`, so it looks dead; I did not check dynamic imports or other packages. First step of 5b: confirm, then delete or fix it.
- For section K I read the admin pages, layout, nav, switcher and views, not the API routes behind them. Whether the platform role may read audit rows across accounts (needed for "last activity" for the developer) I did not re-check in 010.
- **Added with V1 to V6 (docs only again; nothing run).** Read in full: `lib/portal/pg/org.ts`, `orgs.ts`, `organisations.ts`, `lib/session-version.ts`, the login route's decision part, `lib/auth.ts` to line 175, 010's grants and audit policies, `users.ts` `update`, `account.ts` `resetPassword`. NOT read: `middleware.ts`, `authenticateToken` and `requireAuth` after `lib/auth.ts:175`, `lib/audit.ts` (`writeAudit`), `lib/jwt.ts`, the logout route. Section M (impersonation) depends on those; reading them is step 1 of its stage. Claims about PostgreSQL (a `SECURITY DEFINER` function under FORCE RLS, a column default read from `current_setting`) are from knowledge and are tests in L and M. No mockup file with wording notes exists in `docs/` (search found none); the wording notes are in K5 here.

---
## A. Inventory: where access is decided today

### A1. Role names (every place the three names appear)
- Type: `packages/types/auth.ts:1` (`Role`), `:3` (`ROLES`). `User.role` `:14`, `allowed_projects` null only for admin `:8-13`.
- Database CHECKs: `001_app_tables.sql:17` (legacy `app_users.role` default `'viewer'`) and `:21` (`app_users_role_check`); `005:68` (`app_memberships_role_check`); `007:115` (`app_datasets_hidden_roles_check`) and `:138` (`app_dataset_fields_hidden_roles_check`). `013` names no role (its `hidden_roles` mention at `:114` is a column-grant list). **No policy in 010 names a role** (checked by search; its only match is a comment at `:15`): RLS in this project is about the account and the person, never the role.
- Validation: `lib/admin/types.ts:85,91,96` (add, link, update schemas), `lib/portal/pg/users.ts:122`, `lib/datasets/model.ts:19` (`ROLE_IDS`), `:47,55,66` (`hiddenRoles` schemas).
- Screens: `components/admin/users-view.tsx:12` (role list), `components/admin/datasets-view.tsx:18` (labels), `:213,240` (who-sees checkboxes), `components/shell/org-switcher.tsx:87` and `app-shell.tsx:62,128` (role printed as text).
- Dev-only mock: `lib/portal/preview.ts:5,12-19` (preview roles), `lib/portal/mock/dashboard.ts:27,34,48`, `mock/admin-store.ts:63-68` (seed members), `lib/builder/fields.ts:12` (`hiddenFor`).

### A2. Capability map (`packages/types/portal.ts`)
- `:17-29` the 12 capabilities. `:31-40` Admin: dashboards.view/edit/delete, integrations.manage, admin.view, settings.view, settings.org, datasets.manage. `:41` Builder: dashboards.view/edit/delete, settings.view. `:42` Viewer: dashboards.view, settings.view. `:45-50` `capabilitiesFor(role, isPlatform)`: the developer gets Admin's list plus orgs.manage, hosts.manage, settings.system, terminal.run (`:46`).
- Where a capability is the gate: integrations `lib/portal/pg/integrations.ts:28` (anyone without `integrations.manage` gets not_found), hosts `:246,276`; users `pg/users.ts:17` (`admin.view`), link `:93` (`orgs.manage`); organisations `pg/organisations.ts:38,52,85`; datasets `lib/datasets/pg.ts:30`; settings `pg/settings.ts:28,36,42`; account `pg/account.ts:73,82`; admin tabs `app/dashboard/o/[orgSlug]/admin/layout.tsx:12-17`; content/versions/grants routes `app/api/portal/o/[orgSlug]/content/route.ts:23`, `dashboards/[nodeId]/versions/route.ts:18,31`, `.../grants/route.ts:16,27`.

### A3. Memberships and "one account per request"
- `005:60-72` `app_memberships (org_id, user_id, role, is_active)`, unique `(org_id, user_id)`; it is also the target of the composite FKs in 006 (grants) and 009 (tracking scope).
- `requireOrg` (`pg/org.ts:23-47`): active login, then either the developer flag (`:29-30`) or one active membership joined to an active account (`:33-37`); anything else is NotFound (never "forbidden", so existence is not confirmed). Returns a frozen, branded `OrgCtx` (`:3-14`). `listAccessible` (`pg/orgs.ts:10-30`) is the same logic for the switcher. `withOrg` (`pg/context.ts:8`) opens a `portal_app` transaction whose first statement sets `app.org_id` and `app.user_id` (`pg/tx.ts:15`). **One account per request, always.**
- Not cached: `requireOrg` asks the database every time, so a role change is effective at once. The 60 second user cache (`lib/auth.ts:94-115`) holds only the login row.

### A4. Grants (`app_grants`, 006:132-146)
- `access` is `view|edit|manage`; `node_id NULL` means the whole account; unique per `(org, user, node)`; the grantee must be a member of the same account (composite FK `:143`); no deny rows.
- Resolution `pg/access.ts:44-98` (`loadTree`): admins and the developer get `manage` on every node (`:63`); everyone else is default deny, the NEAREST grant wins (node, then folders upwards, then account-wide, `:66-79`), and a grant never exceeds `view` unless the role holds `dashboards.edit` (`:69,78`). Folder names leading to a granted item are shown (`:87-95`).
- Operations `pg/content.ts:47-91` (`checkGrants`): create/rename/move need `edit` on the node (and target); delete needs `edit` on everything live inside; restore needs `edit` on the root. `needsGrant` (`:51`) is false for admins.
- Reading and writing grants: `pg/dashboards.ts:48` (`grantRows`), `:70` (`get`, `yourAccess` is `manage` for admins `:78`), `:137` (`grants`), `:152` (`setGrants`, dashboards only, direct user grants only, admins only via `canManageGrants`, `mock/grants.ts:23`). **There is no API or screen that sets a folder grant or an account-wide grant** (PROGRESS stage 2a "Open").
- DECISIONS "M5 access rules": `manage` gives nothing beyond `edit`; only admins and the developer change grants.

### A5. RLS and helper functions (all in 010)
- Helpers `:132-146`: `app_current_org()`, `app_current_user()` (both `NULLIF(...,'')::uuid`), `app_is_platform()` = `current_user = '<platform_role>'` (no setting to forge).
- Tenant policy `org_id = app_current_org()` on seven tables `:155-165` (user_projects, content_nodes, dashboard_versions, grants, integrations, datasets, dataset_fields). Restrictive policies keep `env:` integrations platform-only `:176-182`. Memberships: tenant + `self_read` (own rows in ANY account) + `platform_all` `:185-192`. Audit `:195-201`, settings `:204-225`, hosts `:228-234` (read: global or own account; write: platform only).
- Not row-secured by design: `app_users`, `app_orgs` (`:54-56`): `requireOrg` needs them before any context exists.
- Grants matrix `:236-314`; assertions `:317-412` (including "every app_* table except app_users/app_orgs has FORCE RLS" `:398-403` and "platform role holds nothing outside its list" `:385-393`). **Any new table or role change must keep these true; 010 runs once, so new files must repeat the assertions for their own tables (section G).**
- `portal_app` has SELECT only on `app_orgs` (`:247`): it cannot create or rename an account. `portal_platform` can INSERT/UPDATE `app_orgs` and memberships, no DELETE (`:309-310`).

### A6. What each role can do today
| Area | Admin | Builder | Viewer | Developer |
|---|---|---|---|---|
| Content | everything incl. top-level folders (`access.ts:63`, `tree.ts:106`) | view/edit/create/delete where a grant gives `edit`; not top-level folders; read-only dashboards lock edit (`builder/settings.ts:175-177`) | view where granted | everything |
| Grants | change who has access (dashboards only) | no | no | yes |
| Connections (integrations) | create/edit/test/delete own account's (`integrations.ts:28`); not env: rows | not_found | not_found | yes; plus the host allowlist (`:246,276`) |
| Datasets | manage own account's (`datasets/pg.ts:30`, DECISIONS T3); catalogue view | catalogue only | catalogue only | all accounts |
| Users | add, change role/active, reset password (`users.ts:60,117`, `account.ts:71`); cannot link existing logins (`users.ts:93`) | no | no | also link, create accounts (`organisations.ts:50,83`) |
| Settings | account scope (`settings.org`) | own user scope | own user scope | system scope too |
| Other | not the SQL terminal | | | terminal (R7) |

### A7. Session and token
- JWT claims: `sub`, `iat`, `exp`, optional `tv` (`types/auth.ts:19-29`). No role, no account. A crafted claim is ignored.
- `loadUser` (`lib/auth.ts:126-146`) reads the LEGACY `app_users.role`, refuses a value outside `ROLES` (`:137`) and sets `allowed_projects` null for legacy `admin`, `[]` otherwise (`:143`). `app/api/auth/login/route.ts:85` also refuses any login whose legacy role is outside `ROLES`. **If `ROLES` becomes admin|user while a legacy row still says `builder` or `viewer`, that login is locked out.** This is the one place where a role rename can lock people out; section C handles it.

### A8. Legacy `app_users.role` and the 009 backfill
- 009 `:75-78` creates one WorldRisk membership per `app_users` row with `role = app_users.role` (so `builder` and `viewer` pass straight into the memberships CHECK). ADARS gets nobody (`:86`). It must never be re-run after the portal has created logins (checklist, "Cut-over order").
- New logins get legacy `'viewer'` (`pg/users.ts:74`, DECISIONS S1); the column is "legacy, read by nothing after M5" (PLAN_BUILDER 3.1) but is in fact still read by login and `loadUser` (A7).

### A9. Related decisions that stay or change
Stay: S2/S3/S8 (reset rules, platform admins untouchable), I9 (non-managers get not_found), T3 (admins manage datasets), the 20/min per-account test limit (P6). Change with this plan: "builders and viewers are default deny" becomes "Users are default deny"; "manage" disappears; S2 ("a login in another organisation cannot be reset") is rewritten in terms of the actor's tree (section E).

---
## B. Data model: sub-accounts

### B1. How the link is stored (all enforced by the database, no trigger needed)
New columns on `app_orgs` (a new migration, section G):
- `tier smallint NOT NULL` (1 = top, 2 = sub) and `parent_id uuid NULL`, `parent_tier smallint NULL`.
- `CHECK ((parent_id IS NULL) = (tier = 1))`, `CHECK (parent_id IS NULL OR parent_id <> id)`, `CHECK ((parent_id IS NULL) = (parent_tier IS NULL))`, `CHECK (parent_tier IS NULL OR parent_tier = 1)`.
- `UNIQUE (id, tier)` and `FOREIGN KEY (parent_id, parent_tier) REFERENCES app_orgs (id, tier)` (match simple: a top account has NULLs and is skipped).
- Effect: a parent must exist and must itself be a top account (`tier = 1`), so a sub-account cannot have a parent that has a parent, a cycle is impossible (a sub-account can never be a parent), and a top account that has children cannot be turned into a sub-account (the FK from its children would break). Existing rows become top accounts (`tier = 1`, no parent): WorldRisk and ADARS stay as they are, two unrelated tops.
- `parent_id` and `tier` never change after creation: re-parenting is the developer's job by hand. The platform role's table-wide UPDATE on `app_orgs` (010 `:309`) is replaced by column-level UPDATE on `name` and `status` only.
- `portal_app` still cannot write `app_orgs` directly. Sub-account creation goes through one `SECURITY DEFINER` function (B5).
- Alternative considered: a trigger like the content tree's. Rejected: more code, harder to prove, and the declarative form is checkable by the same pg_constraint queries the other migrations use. **Not yet run on a real server; smoke tests in section H prove it.**

### B2. Suspended and archived
- An account is **usable** only if its own status is `active` AND (it has no parent OR its parent is `active`). So suspending or archiving a top account closes all its sub-accounts at once; suspending one sub-account closes only it. Closed means NotFound for everyone including the developer (the rule that exists today, 010 smoke test "organisation status"); only the developer can reactivate (status changes stay developer-only). Question Q3.
- `requireOrg` and `listAccessible` apply this in the same query. Data is never touched by a status change.

### B3. How the top account's control is enforced: (a) effective role vs (b) copied memberships
**(a) Effective role, computed from the parent. Recommended.** The role a person has in account X is:
1. nothing if X is not usable (B2), for everyone, the developer included;
2. else the developer: Admin (flag, as today);
3. else the higher of (their own active membership in X) and (Admin, if X has a parent T and they hold an ACTIVE Admin membership in T).
No row is copied. Nothing flows upward (a sub-account Admin gets nothing in the top) or sideways (sub to sub, top to another top).

**(b) Copy memberships** into every sub-account (a row for each top Admin in each child). Rejected:
- Drift: adding or removing a top Admin must touch every child, in one transaction, forever; a missed row is a silent hole (too much or too little access). With (a) there is nothing to forget.
- A new sub-account needs a backfill of all top Admins; a deactivation must be repeated N times and audited N times.
- It lies in the data: the child's Users screen would show people who were never added there, and the last-admin rule (below) cannot tell "added" from "copied".
- It collides with the unique `(org_id, user_id)` when a top Admin is also an explicit User of the child.
Cost of (a): the one rule lives in one place (one SQL query used by `requireOrg` and `listAccessible`, plus a stable SQL function `app_effective_role(org, user)` for the smoke tests). Because `self_read` (010 `:189`) already lets a person read their OWN memberships in any account, the query works under `withUser` with no new privilege and no `SECURITY DEFINER`.

### B4. What changes in RLS, `requireOrg` and `OrgCtx`
- **Tenant policies do not change.** `app.org_id` stays "the one account this request works in": for a top Admin working inside a sub-account it is the SUB-account's id, and every content, grant, integration, dataset and settings row is read and written under that id exactly as today. The composite FKs (006, 007, 009) keep every row inside its own account. This is why (a) is cheap: no policy of the seven tenant tables, memberships, audit, settings or hosts is edited.
- `requireOrg` (`pg/org.ts:23-47`): the membership query is replaced by the effective-role query above; it returns the effective role. `OrgAccess` gains `via: 'member' | 'parent' | 'developer'` and `parent: { slug, name } | null` (`types/portal.ts:53-60`) so screens can say "Admin (from Acme)". The branded `OrgCtx` stays: still the only thing the repositories accept.
- `listAccessible` (`pg/orgs.ts:10-30`): top accounts the person is a member of; sub-accounts where they are a member OR where they are an active Admin of the parent; the developer sees every usable account.
- RLS does not know roles (A5), so "a User cannot write" is enforced by the app, as today. Optional hardening, NOT proposed now: restrictive write policies on integrations/datasets/memberships/grants that call `app_effective_role` for `app_current_user()`. It would make roles database-enforced, but `app.user_id` is still set by the app, so it adds depth, not independence. Listed so Jay can ask for it.
- `app_orgs` stays unsecured (it must be readable before a context exists); it now also exposes the parent link to any `portal_app` session. Account names and slugs were already visible to it; no client-facing screen lists accounts the person cannot enter.
- Audit: an action is written with the account it happened in (the sub-account). When authority came from the parent, `detail.via = 'parent'`. A sub-account's Admins and the top's Admins both read it by working in that sub-account (policy `:197-198` unchanged). A rolled-up "all sub-accounts" audit view for the top would need one new policy; deferred.

### B5. Sub-account creation and the cross-account reads
- `app_create_sub_account(parent, name, slug)`: `SECURITY DEFINER`, pinned `search_path`, EXECUTE for `portal_app` only. It checks that the parent is a usable top account and that `app.user_id` is an active Admin of it (explicit membership only; the developer does not use this function), enforces a cap of sub-accounts per top (`sub_account_cap`, default 25; archived sub-accounts do not count, suspended ones do), inserts with `tier = 2`, and returns the new id. Same trust as the rest of the tenant path: `app.user_id` is set by the app. The developer creates accounts (top or sub) through the existing platform path (`pg/organisations.ts:50`), which gains a parent selector; that path does not go through this function. A TOP account (customer) can also be created by a customer manager, through a second function of the same kind (L2).
- Reads across a top's children (the top Admin's sub-account list with member counts) loop over children with one `withOrg`-style transaction each, as `removeHost` does (`pg/integrations.ts:285-292`); N is at most the cap. Authorisation comes from the effective-role query first.
- A child's Users list shows the inherited top Admins read-only ("from Acme"), through a small `SECURITY DEFINER` function that returns only usernames of active Admins of the current account's parent. A child's Admin cannot edit or see anything else of the top.

### B6. The switcher
Lists top accounts and, indented under each, its usable sub-accounts the person can enter; the label shows the role and, for inherited access, "via Acme". A top-account User sees the top, and only those sub-accounts where they hold their own membership. The remembered-account cookie (`lib/portal/org-pref.ts`) stays UI only.

---
## C. Roles: Admin and User

### C1. What changes
- `Role = 'admin' | 'user'` (`types/auth.ts:1,3`); `User.role` (global, legacy) is dropped from `User` and from `lib/auth.ts:126-146`; `allowed_projects` stays `[]`/null only for the old query filters (to be resolved with `filters.ts`, see "not verified").
- Capability map (`types/portal.ts:31-50`): User = `dashboards.view`, `settings.view`. Admin = today's Admin list. New: `accounts.create` (Admin of a top account; developer) for sub-accounts. Developer = Admin + orgs.manage, hosts.manage (now also approving host requests), settings.system, terminal.run.
- `edit` is no longer a capability a role holds: it comes from being an Admin, or from an "as Admin" grant on a node (D1, question Q1). The gates that test the capability `dashboards.edit` (`access.ts:69`, `content.ts:48-56`, the three routes in A2, `builder/settings.ts:175-177`, `tree.ts:107`) become "Admin, or an edit grant on this node".
- UI labels: "Admin" / "User"; datasets "who sees this" has two boxes (Admins, Users); switcher and shell print the role and "via".

### C2. Database changes (migration 014, section G)
- Replace `app_memberships_role_check` with `IN ('admin','user')`; replace `app_datasets_hidden_roles_check` and `app_dataset_fields_hidden_roles_check` with `<@ ARRAY['admin','user']`; replace `app_users_role_check` and the default `'viewer'` of the legacy column with `'admin'|'user'` and `'user'`.
- Data, in one transaction, **in this order** (grants must read the OLD roles): (1) grants: a viewer's `edit`/`manage` becomes `view` (otherwise merging builder and viewer into User would WIDEN every viewer who had an unused edit grant, because today `access.ts:78` ignores it); a builder's `manage` becomes `edit`; (2) memberships `builder` and `viewer` become `user`, `admin` stays; (3) `hidden_roles`: `builder` and `viewer` collapse into `user`, and a dataset or field hidden from EITHER becomes hidden from `user` (the safe direction: nobody sees more; the count of narrowed ones is printed); (4) legacy `app_users.role` the same mapping.
- No promotion, ever: a conversion only maps to `user`; `admin` is never produced from another value. A test asserts "admins before = admins after".
- Count report: `RAISE NOTICE` lines per account: members by old role, grants changed (by old to new), datasets and fields narrowed, legacy rows changed; plus one summary audit row per account (`org_id` = that account, action `migration.roles_to_user`, counts only). Jay saves the psql output with `\o` (it also lists each converted username and old role, so a by-hand promotion list or an exact undo exists).

### C3. Session and JWT
No token change. The token carries no role. Because requireOrg reads memberships live, a person converted by 014 is a User at their next request; no session needs ending. The legacy column is no longer read by login (`login/route.ts:85` drops the `roleOk` test) or `loadUser`, so a stale legacy value can never lock anyone out; it is kept (mapped) and dropped in a later migration. `users.ts:74` writes `'user'`.

### C4. Audit
Role changes keep `user.update` with `{role}`; add `from` and `to`. Conversion is audited by the 014 summary rows. Inherited authority is audited with `via: 'parent'` (B4).

---
## D. Permissions (files and folders)

### D1. Levels
Two: **As User = `view`**, **As Admin = `edit`**. `manage` is removed: it never gave more than `edit` (DECISIONS M5 access rules), and grants are changed only by account Admins and the developer. `app_grants_access_check` becomes `IN ('view','edit')` (014).
**Open reading of rulings 1 and 6 (question Q1):** this plan lets a User-role member hold an "as Admin" grant, meaning "may edit this file or folder, and what is inside it", and nothing else (no grants, no users, no connections, no datasets, no top-level folders). Without that, "as Admin" would only be meaningful for people who are already Admins. The schema is the same either way; if Jay wants Users strictly view-only, the effective-access function caps every non-Admin at `view` and the UI hides the choice (one line plus the 014 grant cap).

### D2. Who has what
- Admin of the account (explicit, inherited from the top, or the developer): everything, no grant rows needed or shown ("Admins: everything").
- User: only what a grant gives. Nearest grant wins going up the tree (node, folders, account-wide), so a nearer "as User" narrows a broader "as Admin" (kept from `access.ts:66-79`). **Account-wide** = a grant with `node_id NULL`, shown as "Everything in this account".
- A top-account User inherits NOTHING in sub-accounts. To give them access there, an Admin adds them to the sub-account (as User) and then grants; grants stay inside one account (the composite FK, 006 `:143`, is not changed). Top-account grants never flow down.
- Who may grant or revoke: Admins of that account (explicit or inherited) and the developer. A User with an edit grant cannot grant.

### D3. A User with no grant
Sees nothing: the tree is empty and the page says "You don't have access to any dashboards in <Account> yet. Ask an admin of <Account>." The account still appears in the switcher, so the person can tell why. Today's rule that the folder names leading to a granted item are visible (`access.ts:87-95`) stays: it reveals ancestor folder names only.

### D4. Edit, delete, move
- Create/rename/move need edit on the node and on the target; delete needs edit on everything live inside the folder (`content.ts:47-91`, unchanged). Only Admins create top-level folders (unchanged). A dashboard marked read-only blocks edit for non-Admins (`builder/settings.ts:175-177`, unchanged).
- Moving a node keeps grants set ON it; access it had through its old ancestors is gone and it gets the new ancestors' (the tree is read live). The move screen says so.
- Soft delete keeps grant rows, so restore returns the same access; hard delete is not granted to `portal_app`, and the FK cascade (006 `:144`) only fires if the developer deletes by hand.

### D5. Self-lockout rules
1. Nobody changes their own role or active flag (exists, `OWN_MEMBERSHIP`, `users.ts:128`).
2. Last-admin rule counts effective Admins: a top account must always keep one active explicit Admin; a sub-account may lose its last explicit Admin only while at least one active top Admin exists. Same message as today (`LAST_ADMIN`). Checked under the per-account advisory lock (`users.ts:125`), plus the top's lock when a top Admin is demoted (it can strip the sub-accounts' only admin).
3. The developer cannot be edited by anyone (S8).
4. Revoking a grant never removes Admin access (Admins have none to lose).
5. **Customer managers (V6, L4).** A customer created by a manager starts with exactly one Admin, the manager. Rule 2 counts them like anyone, and rule 1 stops them removing themselves, so a manager cannot orphan a customer; the one exception (leaving after a hand-over, only while another active Admin exists) is question CM5. The customer's own Admins MAY remove or demote the manager (the customer is theirs). A login flagged as manager is not a normal member for resets: see E.

### D6. Screens
(a) Per file or folder: an "Access" panel (the read-only panel from `DashboardView.grants` becomes editable and also works on folders), rows "As User" / "As Admin", an "Everything in this account" row, inherited rows labelled with their source. (b) Per person: in Admin > Users, a person's access page listing their grants with add/remove, and a toggle for account-wide. (c) The empty state (D3). New API: grants for a node (dashboard or folder), for a person, and account-wide; `setGrants` (`dashboards.ts:152`) generalises beyond dashboards.

---
## E. Account management

- **Create a sub-account:** an Admin of a customer (cap per top, 25, a safety limit only, V2) and the developer. Nobody creates a sub-account under a sub-account (B1). Question Q2.
- **Create a customer (a top account): the developer or a customer manager (V6, was developer-only).** The manager's way is one database function that makes them the first Admin (L2); there is no other non-developer path.
- **Users per account:** unchanged tables. An Admin (explicit, or inherited) of account X adds new logins to X, changes X roles, deactivates, resets passwords (`users.ts:60,117`; `account.ts:71`). A new login is made with a one-time password (unchanged).
- **Same login in a second account (ruling 4).** Today only the developer can "link" an existing login (`users.ts:93`); keep that for the general case, because an Admin who can type any username or email learns whether it exists (today a taken username/email already gets one non-revealing message, S5). What a top Admin CAN do without the developer: **add a login that already belongs to an account in their own tree** (the top itself or any of its sub-accounts) to another sub-account of that tree, picked from a list of people they can already see, so nothing new is revealed. A person in two different trees is the developer's. A later optional request flow ("ask the developer to link this person") is possible, not planned. Question Q5. **Managers get nothing extra here (V6):** a manager works in one customer's tree at a time, so a client's person who already exists under another customer is still the developer's to link (a manager's attempt gets the same one non-revealing message as today).
- **Password reset rule (S2 rewritten):** an Admin may reset a login only if EVERY account that login belongs to is one the actor is an effective Admin of. So a top Admin can reset a login that sits in two of their sub-accounts, a sub-account Admin cannot reset one that also sits in a sibling (`account.ts:84-86` today asks "any other account?"). **Added for managers (checked against the code):** that rule alone is not enough. A manager who has only ONE customer so far shares no other account, so that customer's Admin would pass it, reset the manager's password and take over the login, which later holds every other customer. So: **a login flagged as customer manager can be reset only by the developer** (and by themselves in their own profile); the check reads the flag in the same statement as the write, like `NOT is_platform_admin` today (`account.ts:95,100`).
- **"Manage them as their own" covers (for a top Admin, inside each sub-account):** content and permissions, users and roles, connections, datasets, account settings (`settings.org`), the account's audit, renaming the sub-account. **Not covered:** suspend/archive/reactivate (developer), a third level, moving a sub-account to another top, host approvals, global hosts, managed `env:` sources, the SQL terminal, system settings, deleting accounts, the platform flag.
- Connections are per account; a top does not share its connection with sub-accounts automatically (a possible later feature, out of scope). Account settings are not inherited by sub-accounts in v1.
- A combined audit log across a top account and its sub-accounts is **deferred** (not in any stage here): each account has its own audit, and a top Admin reads each sub-account's audit by entering it (K, Activity tab).
- Naming: the Admin tab called "Accounts" today is login security (sessions, password reset, `components/admin/accounts-view.tsx`). With accounts meaning organisations it must be renamed (Q6).

---
## F. Hosts: self-service for public addresses, approval for the rest

### F1. Where things stand
Today an Admin can save a connection only if the exact host is on the allowlist (`pg/integrations.ts:124-128` calls `reservedHost`, then `entriesFor` + `covering`, `lib/integrations/allowlist.ts:8-16`); only the developer writes the list, always as a GLOBAL row (`integrations.ts:243-267`), although the table already supports per-account rows (007 `:45`, 010 `:230-234`). At connect time `resolveTarget` (`target-guard.ts:103-118`) resolves once, refuses if ANY address is in the never-list (loopback, 0.0.0.0, 169.254/16, ::1, ::, fe80::/10, fd00:ec2::254 `:22-28`), this server's own addresses, or the portal database's host, and connects to the checked address (P4). **Private ranges (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7) are NOT in the never-list: today they are protected only by the allowlist.** Removing the allowlist gate for self-service therefore needs a new "public address" test.

### F2. The rule
A host is **public** when it is a DNS name with at least one dot (not `.local`, `.internal`, `.lan`, `.home.arpa`, `.corp`, `localhost`, no single-label names) or an IP literal, AND every address it resolves to is a global unicast address. Not public: 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4; IPv6 ::/128, ::1, fc00::/7, fe80::/10, ff00::/8, 2001:db8::/32, 100::/64, and the IPv4-in-IPv6 forms (::ffff:0:0/96, 64:ff9b::/96, 2002::/16) judged by the IPv4 address inside. One non-public address among several makes the host non-public (a name with one public and one private record is refused). I did not verify how Node's `BlockList` treats the embedded-IPv4 forms (the comment at `target-guard.ts:41` says mapped addresses are judged as IPv4); test it (H).
- **Self-service path (Jay's amended Q4):** public host, `ssl_mode` at least `require`, and the port is allowed by the **integration kind**. Each kind declares its default and allowed ports next to its other facts (today postgres 5432 and mysql 3306; the kind list is `INTEGRATION_KEYS`/the kinds in `lib/integrations`, I did not re-read how it is laid out); adding a kind adds its ports; there is no single global port list. No developer needed, no allowlist row.
- **What `require` does and does not do:** it encrypts the connection but does NOT check who is at the other end (a man in the middle on the internet path could present any certificate). "Verify certificate" (`verify-full`) is a later option, offered per connection; it is not in this plan.
- **Approval path (private range, a port the kind does not allow, or `ssl_mode disable`):** the Admin files a request; the developer approves or denies.
- **Never overridable, even by approval:** the never-list, this server, the portal database host (P3). Those stay for managed `env:` rows made by 011 only.

### F3. Where entries live
- Public hosts: no row. The connection row is the record.
- Approvals: the existing `app_allowed_hosts`, as a row with `org_id` = that account (and exact port range), written by the developer. An approval covers that account only, not its sub-accounts or its parent (the developer can add a row per account, or a global row, as today).
- Requests: new table `app_host_requests` (account, requester, host, port, ssl wish, note ≤ 300, status `pending|approved|denied`, decided_by, decided_at, decision note), tenant RLS, platform policy to read and decide, column-level grants so the requester cannot touch the decision columns. Approving writes the `app_allowed_hosts` row and updates the request in one platform transaction. Limits: at most 5 pending per account and 20 requests per account per day (counted from the table).
- The decision is made at the connection use as well as at save: the same classification runs in `prepareTarget` (`test-connection.ts:153,165-173`) before every test, sync and (later) executor run, and the connection is made to the address that was checked (P4 already). So DNS changing after the save (rebinding to a private address) is refused when used, not only when saved.
- `resolveTarget` gains one input, "this host is approved for this account", which allows non-never-list private addresses; without it, private addresses are refused.

### F4. Test-connection abuse (a client using the portal to probe networks)
The 10/minute per connection and 20/minute per account limits (`lib/rate-limit.ts:77-78`) are in memory, per process, and reset on restart, and a client can multiply them by adding connections. Add durable limits counted from the audit log (`integration.test` rows, `pg/integrations.ts:208`): per account per day (proposed 200 tests, 10 distinct new hosts, at most 10 stored connections). Self-service restricts the ports (above), so a client cannot sweep ports. The category answers (`refused` vs `timeout`) are kept for public hosts only; for an approved private host they are fine too (the developer chose it). Failed refusals ("not public", "needs approval") are audited and count toward the daily cap.

### F5. Audit
`integration.create/update` get `hostMode: 'public' | 'approved'`; new `host.request`, `host.approve`, `host.deny` (with the request id, host, port, requester; org_id = the requesting account), `integration.host_refused` (reason class only: not_public, port, tls, never_list; never resolved addresses). Approvals are visible to the account's Admins in their audit.

### F6. Stays platform-only
Writing `app_allowed_hosts` (approvals, global rows), the never-list, managed `env:` sources (011), host removal checks (`removeHost`, I12), `INTEGRATION_KEYS`, the SQL terminal, status changes. Public-address self-service never reaches `localhost:5432` or the portal database (P3 holds).

---
## G. Migrations and cut-over

### G1. In place (005/006/007/010) or new files?
Recommendation: **leave 005 to 013 byte-for-byte unchanged and add three new files.** Reasons:
- Review: Jay approved those files; a change in place hides a role rename inside 800 lines he already read. 014 to 016 are small, each reviewable alone.
- The count report (ruling 7) only exists if the old shape is created first and converted by a file that can count. In place, 009 would have to map roles while backfilling and the report would be partial.
- Rollback: each new file has its own `.down` and can be rolled back without touching 005 to 013; rolling back an edited 005 means rolling back everything above it.
- Mechanical check: `db/test/check_migrations_mechanical.sh.example` proves 005 to 013 stay unchanged (any change to executable lines fails, a new file also fails by design, `:12-14`). With new files its only output is "FAIL (new file)" for 014 to 016 and "mechanical" or nothing for the rest; run against the commit before stage 5, the absence of any other FAIL is the proof. A one-line tweak (report new files, do not fail) is optional. I have not run it.
- Cost of the new-file route: between 005/009/007 and 014 the database briefly has the three role names; harmless because nothing runs in between (one cut-over window), and the same 014 handles real converted data and the throwaway database.
- In place WOULD be simpler if the apply were not so close: 013 was edited in place because nothing had been applied and nothing needed converting (DECISIONS T1). Here something does (legacy users, grants, hidden_roles), so a conversion file is the honest shape.

### G2. The files
- **014_roles_admin_user** (+ down): section C2; grant levels `view|edit`; legacy column. Pre-check refuses to run if app_users has no admin. Down: `admin` stays, everyone else returns as `viewer` (the safe direction) and the CHECKs return to three names; the builder/viewer distinction is restored only from the saved report. Honest limit: the down cannot know who was a builder.
- **015_account_hierarchy** (+ down): section B1, B3 (function `app_effective_role`), B5 (`app_create_sub_account`, inherited-admins function), column-level UPDATE on `app_orgs` for the platform role; re-runs the relevant 010-style assertions (platform holds nothing new, `portal_app` cannot write `app_orgs`, EXECUTE only where intended). Down: drop functions, FK, columns; refuses if any sub-account exists (delete them by hand first).
- **016_host_requests** (+ down): `app_host_requests` with `org_id NOT NULL`, RLS ENABLE + FORCE, policies, grants; repeats the generic "every app_* table has FORCE RLS" and "platform role holds nothing outside its list" assertions with the new table added to the platform list. Down: drop table.
- **017_customer_manager** (+ down): section L. **018_impersonation** (+ down): section M. Both are additive, small, own `.down`, and repeat the 010-style assertions for what they touch.
- Existing files that DO change (not migrations): `db/test/rebuild_portal_test.sh.example` (add 014 to 016 after 013; `:75,80` seed `'viewer'` for the two itest logins, which the new CHECK refuses: use `'user'`), `db/test/smoke_m5.sql.example` (the two lines using `'viewer'` as a membership role, `:168,:275`, and new tests), `docs/M5_APPLY_CHECKLIST.md` (order, checks, rollback, a table row each), the `Role` and grant types and about 110 test lines in 24 test files (counted by search: they name the three roles).

### G3. Cut-over order (extends `docs/M5_APPLY_CHECKLIST.md` "Cut-over order")
Same steps 1 to 5 up to 013; then **014, 015, 016 (portal_owner, after 013)** inside step 5; 011 stays `postgres`. The app release that knows admin/user and the hierarchy ships in the same window as 010 (it already must, section 3 of the checklist): the stage 2 app cannot run on the 014 shape. **009 still runs exactly once, before 014**, and never again (it would re-add every login to WorldRisk, and would put legacy `builder`/`viewer` back through the new CHECK and fail loudly rather than silently). Rollback: 016, 015, 014, then 013 and the rest as today. The vzdump at step 1 remains the only full undo.
**V1 to V6 change the cut-over only by adding files: 017 and 018 run after 016 (portal_owner), 017 needs 015, 018 needs 010 and 017.** The order of 014 to 016, 009 once, 011 as `postgres`, and every rollback of the existing steps are unchanged. Nothing in 014 to 016 depends on 017 or 018, so they MAY ship after go-live, in a later window (recommended: they are built after the CMS shell anyway); the app release then hides the features until the database has the functions. Nothing in 017 or 018 touches tracking data or the migration 009 backfill.
Order inside the apply: 014 needs 010 and 013 (it relies on the policies and grants; it sets the account context per account, as 009 does `:68`, because FORCE RLS binds the owner). 015 needs 010 (policies, assertions). 016 needs 010.
Before cutting over with real users: 014's printed report is read by Jay; any Admin among the converted accounts is checked by hand (should be zero changes to Admins).

---
## H. Tests

### H1. New isolation world (extends `tests/integration/harness.ts`; today it has accounts A and B)
Top T with sub-accounts T1 and T2; another top U with sub-account U1; a separate account B. People: `tAdmin` (Admin T), `tUser` (User T), `t1Admin` (explicit Admin T1), `t1User`, `lena` (User in T, Admin in T1), `mike` (Admin on A, User on B, unrelated tops), `uAdmin`, `director`, and a deactivated membership.

### H2. Matrix (each case asserts zero rows or NotFound for foreign ids AND "snapshot unchanged", like `isolation.itest.ts:477-489`; the "has an entry for every exported function" tests `:464-475` force new functions in)
- **Top Admin vs sub-account:** full read/write of content, grants, users, integrations (saved with the host rule), datasets, settings, audit, in T1 and T2; audit rows carry `via: 'parent'`; nothing leaks between T1 and T2 data (T admin in T1 context sees no T2 row).
- **Top Admin vs other trees:** NotFound for U, U1, B and their ids, in every pg function.
- **Sub-account Admin:** no access to T (upward), to T2 (sideways), to U1.
- **Top User:** NotFound in T1 (no inheritance); with an explicit User membership in T1 and one grant, sees only that grant; empty state otherwise.
- **Admin of A vs data of B** (existing matrix, rewritten for admin/user).
- **Same login in two accounts:** `mike` Admin in A can edit/grant/manage there; in B every write and every manage function returns forbidden/NotFound and content edit is refused; the switcher lists both with the right role; changing his role in A does not touch B; deactivating in A leaves B.
- **Developer everywhere:** every account and sub-account enterable, every function allowed, never listed twice, audit written with the account of the action.
- **Hidden-from-everyone:** dataset hidden from `['admin','user']` is visible to the developer only (catalogue empty for Admin and User); a field hidden for both; a node with no grant is invisible to every User and visible to Admins; a dataset with all fields hidden or unlisted does not appear; the account-wide grant to nobody.
- **Status:** suspended or archived TOP closes its sub-accounts for members, top Admins and the developer; suspended sub-account does not close the top; reactivation restores.
- **Roles and grants:** User-with-edit-grant (Q1 yes): edits only inside the granted subtree, cannot grant, cannot create top-level folders, cannot touch connections/datasets/users; nearest-grant narrowing; account-wide grant; move and delete rules (D4); a read-only dashboard blocks a User's edit; last-admin rule with inherited admins; own-membership refusal; reset-password rule with a login in two siblings.

### H3. Database tests (new numbered group in `smoke_m5.sql.example`, 800 and up, both roles)
Hierarchy constraints: self-parent, parent that is itself a sub-account, forged `tier`, top-with-children turned into a sub-account, `parent_id` change, platform UPDATE of anything but name/status, `portal_app` INSERT into `app_orgs` (refused) vs the creation function (allowed only for an Admin of a usable top, refused over the cap, refused for non-Admins and sub-accounts); `app_effective_role` truth table (all combinations of own role, parent Admin/User/none, inactive membership, suspended parent, developer); grants CHECK refuses `manage`; roles CHECK refuses `builder`/`viewer`; `app_host_requests`: tenant isolation, the requester cannot write decision columns, the platform role can decide, per-account approvals do not apply to another account. A **separate migration test**: rebuild to 013, seed old-shape rows (admin, builder, viewer, grants of all three levels, hidden_roles combinations), apply 014 to 016, assert counts, "admins unchanged", "no grant widened", "hidden never widened", the down returns to the safe shape.

### H4. Unit and contract tests
`capabilitiesFor` for admin/user/developer; effective-access function (pure, TS) equal to the SQL function on the truth table (one shared table of cases); the shared portal contract suite (`tests/contract/*.ts`) gets the new functions and runs on the mock AND pg, so the mock must grow the hierarchy in the same stage; `route-manifest.test.ts` for the new routes; host classification table (every range in F2, IPv4-mapped IPv6, decimal and hex IPv4 forms, names without a dot, `.internal`, mixed public/private DNS answers, rebinding between save and test, never-list not overridable by approval, ports and TLS rules, daily caps, approval scoped to one account, audit rows written, no resolved address in any response or audit detail); the login no longer reads the legacy role (a legacy `builder` row still signs in during the transition); a source-scan test that the query compiler and executor (4c/4d) never mention `app_user_projects` or `allowed_projects`; a test that a port outside the kind's list is a request, and that adding a kind adds only its own ports.

---
## I. Build stages (each small, reviewable, with tests; stop for Jay's "approved" between them)
- **5b. Roles admin/user and grant levels view/edit.** First step: check whether anything live calls `lib/queries/filters.ts` (looks like only its test does), then delete or fix it. Migration 014 + down; types, capability map, `ROLE_IDS`, schemas, pg and mock code, labels, preview, `login` (`roleOk`) and `loadUser` stop reading the legacy `app_users.role` (it stays in the table until the data stage and is never trusted); rebuild script and smoke fixes; ~110 test lines. No hierarchy, no new screen. Rollback: 014 down, revert the code. Done when: `pnpm test`, `pnpm test:db`, the smoke test pass on a rebuilt `portal_test`; the migration test shows admins unchanged and a count report; a former builder with an edit grant behaves the same (Q1 yes) and a viewer with a stale edit grant is still view-only.
- **5c. Permissions.** Grant APIs for folders, per person and account-wide, the editable Access panel and the per-person page, the empty state, "edit comes from Admin or a grant" gates. No migration. Rollback: revert the code. Done when: the D matrix cases pass on mock and pg, and an Admin can give a User "as Admin" on a folder and see it work.
  - Built (2026-12-10): the rule in `lib/portal/access-rule.ts` and `grant-logic.ts` (pg and mock); `pg/grants.ts`, `mock/access.ts`; APIs `access/nodes/[nodeId]`, `access/account`, `access/users/[userId]` (the dashboard grants URL still works); `components/access/access-panel.tsx` in dashboard Permissions, the folder and whole-account drawers and Users > Access; empty state; move note; smoke 640 to 649.
- **5d. Hierarchy in the database.** 015 + down, `app_effective_role`, creation and inherited-admin functions, column-level UPDATE, assertions, smoke group 800+, rebuild script. No app code (except types). Rollback: 015 down. Done when: the H3 hierarchy tests pass for both roles and the 010 assertions still pass.
  - Written (2026-12-17, not applied): `db/migrations/015_account_hierarchy.sql.example` + down, with a fifth CHECK (`tier IN (1, 2)`) and `sub_account_cap` (Z1); no type changes; smoke 800 to 877; `db/test/migration_015_test.sh.example` (also holds the suspended, archived and changed-cap cases, which one smoke role cannot set up).
- **5e. Hierarchy in the app.** `requireOrg`, `listAccessible`, `OrgAccess.via/parent`, switcher, sub-account creation screen and API, last-admin and reset rules over the tree, link-within-tree, inherited admins in Users, the "Accounts" tab renamed (Q6), mock hierarchy. Rollback: revert the code (015 stays, harmless). Done when: the whole H2 matrix is green (top/child/sibling/other tree/top User/same login/developer/status).
- **5e2. CMS shell (UI only, section K).** Renames Admin to CMS, moves screens, adds the account tree home and the account page tabs. No migration, no new data. Tests: route/redirect tests, nav tests, the existing admin-route tests renamed, a Playwright-free render test per tab for Admin, top Admin, sub-account Admin, User, developer. Rollback: revert the code (old URLs come back; nothing in the database changed). Done when: every old admin URL redirects to its new place, a User sees no CMS tab and gets not-found on every CMS URL, and no screen lost a function it had.
- **5f. Hosts.** 016 + down, `classifyHost`, `resolveTarget` approved flag, save/test changes, request screen (Connections tab) and the developer's inbox (CMS, K4), durable limits, audit. Rollback: 016 down, revert the code (connections saved before keep working only if still public or approved: a test checks this). Done when: the H4 host table passes and the isolation matrix covers the new functions.
- **5f2. Activity tab and last activity (small data read).** A per-account audit reader and a "last activity" value for the CMS home; no migration if the existing policies allow it (to confirm), otherwise a small 019 (017 and 018 are L and M). Done when: Admin sees only their own account's rows, top Admin sees each sub-account's by entering it, the developer sees any; isolation entries added. Rollback: revert the code.
- **5e3. Customer manager (after 5e2; needs 5d, 5e).** Migration 017 + down (L1, L2: flag, cap, `created_by`, `app_create_customer`, the developer's `app_set_customer_manager`, assertions repeated); the manager's "New customer" on the CMS home; the developer's Managers page; reset rule for flagged logins (E); manager rows in the isolation matrix. Tests: L6. Rollback: 017 down (functions, flag and cap go; customers already created keep their memberships; `created_by` provenance is lost, said in the down's header); revert the code. Done when: the L6 tests pass for both roles on a rebuilt `portal_test`, a manager sees only customers they are an Admin of, a non-manager and a flagged-then-unflagged login are refused by the database function itself (not only by the screen), and no capability outside L1 changed.
- **5f3. Impersonation (after 5f2, so the Activity tab can show it; its own stage).** Migration 018 + down (M2, M5), the start/end/check path, the banner, the guard on the frozen functions, the "Log in as" action in Users. **Step 1:** read `middleware.ts`, `authenticateToken`, `requireAuth`, `writeAudit`, logout (not read so far). **Security review step before "done" (blocking):** run `/security-review` on the stage's diff and walk Jay through the M8 checklist; no merge without his "approved". Rollback: 018 down (refuses while an impersonation is open; audit columns are kept as plain nullable columns, said in the down's header); revert the code. Done when: M8 tests pass and the review is signed.
- **LATER (not scheduled; none is designed here beyond a line):** 2FA (TOTP, developers and managers first; also a step-up for impersonation), login history (a "last sign-in" and a list per person; the rows exist in the audit log today without an account, so tenant Admins cannot read them yet), billing hooks (N), a "blocked" status, a rolled-up audit for a customer.
- **5g. Cut-over rehearsal and docs.** Checklist rewrite (order, checks, rollbacks, now 014 to 018), DECISIONS entries, PROGRESS, one full rebuild + `pnpm test:db` + smoke + migration test, a dry run of 014's report reading. No new feature. Done when: Jay has the printed report, the checklist matches the files, and nothing outside `docs` changed in this stage.

---
## J. Jay's answers (decided 2026-12-09; logged in DECISIONS as U1 to U7)
- **Q1 yes.** A User may hold an "as Admin" grant on one file or folder (edit there and below, nothing else: no granting, no top-level folders, no users, connections or datasets).
- **Q2 yes.** A top Admin creates sub-accounts, cap 25 per top, audited; the developer can change the cap.
- **Q3 yes.** Suspending or archiving a top account closes its sub-accounts.
- **Q4 yes, amended.** Self-service = public host + TLS required + a port the integration KIND allows (F2). Anything else is a developer request.
- **Q5.** An existing login in a second account is developer-only, plus a top Admin may add people already in their own tree to another sub-account of that tree (E).
- **Q6 yes, AMENDED by V4 (2026-12-09).** In the CMS: **Customers** (top accounts) and **Sub-accounts**. "Account" stays the general word in code and on the Users and Access screens. Today's "Accounts" tab (sign-in and sessions) is still renamed "Logins".
- **Q7.** `app_user_projects` stays until the data stage. **New rule:** the query compiler and executor (4c/4d) must never read `app_user_projects` or `allowed_projects`; both are retired in the data stage (a source-scan test enforces it, H4).

---
## K. The CMS (replaces the "Admin" area)
Jay: the portal is moving to a Customer Management System for accounts and users. Dashboards stay the product; the CMS is the control room. On screen: **CMS**, subtitle **Customer Management**. Code and database names stay (org, `orgId`, API paths `/api/portal/o/[orgSlug]/admin/*`).

### K1. Who sees what
- **Developer:** all customers and their sub-accounts, plus create customer, status changes, the host requests inbox, the Managers page (L5), "Log in as" (M).
- **Customer manager (V6):** only the customers where they hold an Admin membership, with their sub-accounts, and a "New customer" button. Nothing else is listed; a customer they are not an Admin of is NotFound by id.
- **Top Admin (a customer's own Admin):** their customer and its sub-accounts, the same screens in each. **Sub-account Admin:** their own account only. **User:** no CMS (no tab; every CMS URL is the standard not-found, like admin pages today, `requireOrgPage(..., 'admin.view')`).
- The tab shows for anyone who is an Admin (explicit or inherited) somewhere. Mike (Admin on A, User on B) sees A's tree in the CMS and nothing of B; while he is working in B the tab stays visible but B is not in his list. The CMS tab replaces today's two tabs "Integrations" and "Admin" (K3).

### K2. URLs
- Home: `/dashboard/cms` (the tree for this person; the developer's extras sit on it). Pattern follows today's `/dashboard/platform/organisations`, which is not tied to one account.
- Account page: `/dashboard/o/[orgSlug]/cms/<tab>`, tabs `overview`, `users`, `access`, `connections`, `datasets`, `logins`, `settings`, `activity`. Keeping it under `/o/[orgSlug]/` keeps "one account per request" untouched: every page still calls `requireOrgPage` for that account.
- Developer inbox: `/dashboard/cms/hosts` (requests, K4). Developer's Managers page: `/dashboard/cms/managers` (L5).

### K3. Home and account page
- **Home (V1, V4):** a list of **Customers**, each expandable to its **Sub-accounts**, with status, user count, connection count, dashboard count (these three already exist in `OrgProfile`, `lib/admin/types.ts:64`; **last activity is new**, stage 5f2). It is the same query for everyone, filtered by who is asking (developer: all; manager: customers where they are an Admin; top Admin: their one customer), so a manager's home needs no special code beyond the button. Buttons: **New customer** (developer and managers, L2), **New sub-account** (an Admin of that customer, Q2). Developer only: rename, suspend/archive/reactivate (today `OrgsView`, `orgs-view.tsx`), host requests badge, a "Manager" column and an "only Admin is a manager" warning (L4).
- **Account page tabs:**
  - **Overview:** name, status, counts, parent ("part of Acme"), sub-accounts if top.
  - **Users:** today's Users screen (`users-view.tsx`): roles Admin/User, invite, deactivate; inherited top Admins shown read-only ("from Acme", B5); "add existing person from my tree" (E). **Developer only: a "Log in as" action on each row** that has an explicit membership in this account and is not a developer or customer manager (M1). While acting, a banner sits on every screen (M3).
  - **Access:** the permissions screens of D6 (per file/folder, per person, account-wide). New in 5c; the CMS tab simply hosts them.
  - **Connections:** today's Integrations screen (`integrations-view.tsx`) including the host rule and requests (F).
  - **Datasets:** today's Datasets screen (`datasets-view.tsx`).
  - **Logins:** today's "Accounts" screen (`accounts-view.tsx`: reset password, sessions), renamed (Q6). Kept as its own tab so the first pass is a pure move; folding it into a per-person panel on Users is possible later.
  - **Settings:** the account profile (today `orgs-view.tsx` for an Admin) and account name. The preference screen (`/dashboard/o/[orgSlug]/settings`, personal, account and system scopes) **stays a top-level Settings tab**: it is for everyone, including Users, and is not customer management.
  - **Activity:** that account's audit (new read, 5f2). A combined log across sub-accounts is deferred (E).
- **Decision: Connections and Datasets move INTO the CMS (recommended).** Reasons: the people who manage them are the Admins who already live in the CMS; a top Admin manages many sub-accounts and the account page is where "which account" is explicit; host requests, approvals and the developer's global host list belong next to connections; it drops the "Integrations" tab so the top bar is Dashboards, CMS, Settings. The builder does not need these screens (it reads the catalogue through its own API; `datasets.manage` and `integrations.manage` gates stay), and the builder can show a "manage connections" link into the CMS for Admins. The alternative (leave both beside the builder) keeps two places where an Admin changes an account and splits the host story; it costs less now. Question CM1.

### K4. Platform-only items, and where each sits
- Status changes, rename of any account: CMS home (developer). Create customer: developer and managers (L2). Flag or unflag a customer manager, set their cap: `/dashboard/cms/managers` (developer only). "Log in as": Users tab (developer only).
- Host approvals and requests inbox, global allowed hosts, managed `env:` sources: `/dashboard/cms/hosts` and the developer view of each account's Connections tab (the "Allowed hosts" button of `integrations-view.tsx:92` moves there).
- System settings (system scope): stay in the Settings tab (developer only, as today).
- SQL terminal (director-only, R7): stays in the builder (`components/builder/sql-terminal.tsx`); not CMS.
- Personal page `/dashboard/account` (own password, own sessions): stays outside the CMS. It is called "My account" today; with "Account" now meaning customer, rename it "My profile" (CM2).

### K5. What maps to what
| Today | New | Kind of change |
|---|---|---|
| top tab "Admin" (`nav.ts:20`, `TabKey`, `activeTabKey`, `editor-shell.ts:11` regex, `SubTabs label="Admin"`) | tab "CMS"; platform paths also map to it | rename, UI only |
| `app/dashboard/o/[orgSlug]/admin/layout.tsx` (tabs) | `.../cms/layout.tsx`: account header + the 8 tabs | moved, rewritten, UI only |
| `admin/users`, `accounts`, `organisation`, `datasets` pages; `integrations/page.tsx` | `cms/users`, `logins`, `settings`, `datasets`, `connections` | pure moves (the views take only `orgSlug`, `orgName`) |
| `app/dashboard/platform/organisations/page.tsx` | `/dashboard/cms` home | moved, UI only (plus the tree after 5e) |
| `admin/page.tsx` (redirects to users) | `cms/page.tsx` redirects to `overview` | UI only |
| Overview tab, tree home, `access` tab, activity, last activity, hosts inbox | new | new screens; data: counts exist, access = 5c, tree = 5e, activity = 5f2, hosts = 5f |
- **Old URLs redirect (permanent, in `next.config` or the old pages):** `/dashboard/o/:slug/admin` and `/admin/users`, `/admin/accounts` (to `logins`), `/admin/organisation` (to `settings`), `/admin/datasets`, `/integrations` (to `connections`), `/dashboard/platform/organisations` (to `/dashboard/cms`). API paths do not change.
- **Files:** `components/admin/*` keep their names and folder in 5e2 (smaller diff, history kept); new files go to `components/cms/` (home, account header and tabs, tree); `components/admin` can be renamed in a later tidy-up. Tests touched: `tests/admin-routes.test.ts` (names only; API paths unchanged), nav tests, `app/dev/pages/[page]` preview uses the views directly and is unaffected.
- **Wording (V4; Q6 amended):** CMS home heading "Customers", row group "Sub-accounts", buttons "New customer" / "New sub-account", the account header says "Customer" or "Sub-account of Acme". Users, Access, switcher and API/code say "account". Tab "Logins" (sign-in), "My profile" (CM2) for the personal page.
- **Not verified:** the API routes behind the screens, any e2e/Playwright suite, and links to `/admin` hard-coded elsewhere (a search for `/admin` and `/integrations` in app and tests is the first task of 5e2).

### K6. Questions that remain (CMS)
- **CM1. Connections and Datasets inside the CMS?** Recommended: yes (K3). If not: they stay as they are beside the builder and the CMS has six tabs; nothing else changes.
- **CM2. Rename the personal page "My account" to "My profile"?** Recommended: yes, so "Account" always means a customer. If not, the CMS and the avatar menu use the same word for two things.
- **CM3. One CMS tab replacing "Integrations" and "Admin"?** Recommended: yes (the top bar becomes Dashboards, CMS, Settings). If not: Integrations stays as a separate top tab and only Admin becomes CMS.
- **CM4. Should a customer manager see only the customers they are an Admin of, or all customers?** Recommended: only theirs (L3, L6). Seeing all customers would need a second way into an account beside membership, which is exactly what the isolation tests rule out; if Jay wants it, the answer is a developer-style read-only list, not membership.
- **CM5. Can a customer's own Admin remove or demote the manager, and may a manager leave a customer?** Recommended: yes to the first (the customer is theirs); yes to the second only while another active Admin remains (a small exception to "nobody edits their own membership", D5).
- **CM6. Cap on customers a manager may create?** Recommended: 20, counted over customers they created (handing one over does not free a slot), raised per manager by the developer. It is a safety limit, not a quota (V2).
- **CM7. Impersonation: what the target sees.** Recommended: nothing live (no email, no popup); afterwards the account's Admins see "Platform support" start/end rows and every action in the Activity tab. Also: 30 minutes fixed, a reason and the developer's password at the start. Alternative: tell the target by email (needs mail infrastructure I did not find).
- **CM8. Unflagging or deactivating a manager who is the only Admin of a customer?** Recommended: warn and list those customers, do not block (the developer must always be able to remove a bad login; the customer is not lost, the developer can add an Admin).

---
## L. Customer managers (V1, V6)

### L1. The flag, and why only the developer can set it
- Two new columns on `app_users` (017): `is_customer_manager boolean NOT NULL DEFAULT false` and `customer_cap smallint NOT NULL DEFAULT 20`, plus `CHECK (NOT (is_customer_manager AND is_platform_admin))` (the developer needs no flag).
- Same pattern as `is_platform_admin`: `portal_app` has column-level INSERT/UPDATE on named columns only (010 `:252-253`, "new columns need an explicit grant"), so by default it cannot write either column; 017 grants it nothing. The platform role has NO grant on `app_users` at all (010 `:304-314`), so the developer sets the flag through one `SECURITY DEFINER` function `app_set_customer_manager(user, flag, cap)`, EXECUTE for the platform role only. It refuses a platform admin, an inactive or unknown login (one message), writes the flag and an audit row (no account). Chosen over a column grant to the platform role because it keeps 010's "platform holds nothing outside its list" assertion true.
- Never in the token (`types/auth.ts:19-29`): read live from `app_users` by the function that needs it, so unflagging is effective at the next request (the 60 s cache holds neither the flag nor memberships).

### L2. Creating a customer
`app_create_customer(name, slug)`, `SECURITY DEFINER`, pinned `search_path`, EXECUTE for `portal_app` only. One transaction: (1) `app.user_id` must be an active, flagged, non-platform login, else one generic refusal for every reason; (2) the same name lock and name-taken check as `organisations.create`; (3) count of top accounts with `created_by` = this user is below `customer_cap`; (4) insert `app_orgs` with `tier = 1` and a new nullable `created_by` (never updated afterwards); (5) set `app.org_id` to the new id for this transaction and insert the manager's Admin membership; (6) audit `org.create`, `detail.via = 'manager'`, in the new customer. Slug derived and suffixed as today, bounded. Why a function: `portal_app` has SELECT only on `app_orgs` (010 `:247`) and a membership insert needs an account context that does not exist yet. Why step 5: FORCE RLS binds the function owner (009 `:68` does the same); I did not run it, so it is a test. Trust is the same as B5: `app.user_id` is set by the app; the flag is re-read inside.

### L3. What a manager can and cannot do (checked against the code)
- **Can:** exactly an Admin's rights in each customer where they hold an Admin membership, and in its sub-accounts (B3a). This needs no new code: `requireOrg` takes the role from the membership and the platform flag only from `app_users` (`pg/org.ts:29-37`). Where they are a User, or have no membership, they are a User or get NotFound.
- **Cannot:** see or enter other customers (`requireOrg` and `listAccessible` are membership-bound); approve hosts (`hosts.manage` is the developer's, `types/portal.ts:46`); change system settings or use the terminal (same line); impersonate (M1); flag anyone (no function reachable by `portal_app`); change the platform flag (no grant, 010 `:346`).
- **Corrections to the recommended start:** (a) creation cannot use `portal_app`'s own grants, so a function is required (L2); (b) the flag cannot be written by the platform role as granted today, so a function is required (L1); (c) the reset hole in E (a manager with one customer could be taken over by that customer's Admin). Nothing else in V6 needed correcting.

### L4. Last Admin, lockout, orphans
D5 rule 5 and the existing last-admin rule cover everything done inside the CMS. One case they cannot see: the developer deactivates a LOGIN (not a membership) that is the only Admin of a customer. The customer then has no active Admin; data is untouched and the developer can still enter and add an Admin. So: the CMS home and Managers page flag "no active Admin" (a count), and unflagging or deactivating a manager first lists the customers where they are the only active Admin (CM8). Unflagging removes only the right to create customers; their Admin memberships stay ordinary rows.

### L5. Hand-over, and the developer's Managers page
The manager creates the customer, then adds the client's first Admin with the normal Add user (new login, one-time password, role Admin); a person who already exists elsewhere is the developer's to link (E). The client's Admin then owns the customer; the manager stays as support or is removed (CM5). There is no "owner" field: "manager of X" is just a flagged login with an Admin membership, so the client's Users screen shows them and the client controls them. Audit is in the customer's own log: who created it, who was added, when the manager left. `/dashboard/cms/managers` (developer): flagged logins, customers created against the cap, customers where each is an Admin, orphans; flag, unflag, change the cap.

### L6. Why membership, not an assignment table
The alternative is `app_manager_customers (manager, customer)` that lets a manager in without a membership. Membership is better because:
- One rule for "who can enter X" (membership, the parent rule, the developer). A table adds a fourth way in that `requireOrg`, `listAccessible`, last-admin and every isolation case would have to learn, in the one place this design keeps simple.
- The client sees and controls a manager's access (a visible Admin row they may remove); an assignment is access the client can neither see nor revoke.
- Hand-over and leaving are visible rows with audit; last-admin counts stay honest; no new table, policy or assertion.
- Cost: moving a customer from manager A to B is two ordinary actions by the developer (add B as Admin, remove A). Assignment would win only if managers should see customers without being Admin (CM4: not recommended).
**Tests (5e3):** (database, both roles) non-flagged, unflagged and platform logins are refused by `app_create_customer`; flagged succeeds with exactly one active Admin membership, `created_by` set, audit row present; the cap refuses the next one; two managers' same name refused; `portal_app` cannot update either column nor the function's tables directly, the platform role can only call the function; (app) a manager is NotFound on every id of a customer they are not an Admin of, in every pg function; an ordinary Admin on a customer they hold; a flagged login cannot be reset by a customer Admin (even with one customer) and can by the developer; unflagging keeps memberships; orphan count; the Managers route is NotFound for everyone but the developer.

---
## M. Impersonation, "Log in as" (V3; developer only)

### M1. Who, and on whom
The actor must be an active platform admin with a normal session, not already acting, who re-enters their password and gives a reason (10 to 200 characters) at the start (rate limited like login). The target is an active login with an active explicit membership in a usable account Y, who is NOT a platform admin and NOT a customer manager. The Admin picks the row in Y's Users tab, so Y is fixed at the start. Eligibility is re-checked on every request, so flagging the target, deactivating them or suspending Y ends it.

### M2. How the session becomes "developer D acting as user X in account Y"
A server-side record in a new table `app_impersonations` (018): id (random), `actor_id`, `target_id`, `org_id`, `reason`, `started_at`, `expires_at` (30 minutes, fixed, no extension; continuing means a new start and a new audit row), `ended_at`, `ended_by`. At most one open record per developer. D's own cookie stays untouched; a second HTTP-only cookie carries only the record id (same attributes as the auth cookie) and is useless without D's valid token whose `sub` equals `actor_id`. On each request `requireAuth` verifies D as today, and if the cookie exists calls a `SECURITY DEFINER` check function (EXECUTE for `portal_app`, since `portal_app` has no grant on the table) that returns X and Y only if the record is open, unexpired and both parties are still eligible; then the request is X, `actedBy` D. Otherwise the cookie is cleared and the request continues as D. End = set `ended_at`: immediate everywhere.
**Why a record, not a token claim:** (1) a claim lives until the token expires; the only revoke is `token_version`, which is optional (`SESSION_VERSION=1`, `lib/session-version.ts`) and would also log D out of everything; (2) the record is checked live on every request, like `requireOrg` already checks memberships, so status, flag and deactivation take effect at once; (3) a copied claim can be replayed and cannot be limited to one open session; (4) expiry, reason and end are data you can audit; (5) `lib/jwt.ts` and signing stay unchanged. Cost: one indexed read per request, only when the cookie is present, never cached (the 60 s cache keeps only D's own login row).

### M3. Banner and end button
Rendered by the server in the shell layout from `actedBy`, fixed at the top of every screen, not dismissible, outside the `data-fx` effects: "Support session: Jay acting as <X> in <Y>. Ends 14:32. [End session]". Every API response during it carries `X-Acting-As`. Logging out while acting only ends the impersonation.

### M4. What the target sees
Nothing live: no notification, no change on their screens (recommended, CM7). Transparency is after the fact: start and end rows (`impersonation.start/end`, with the reason) and every action in between are in Y's own audit, so Y's Admins see them in the Activity tab (5f2) labelled "Platform support". The target is not told by mail (no mail infrastructure found, not verified).

### M5. Audit, with both ids
018 adds `actor_user_id` and `impersonation_id` (nullable) to `app_audit_log`. During a session every row has `user_id` = X (whose authority was used) and `actor_user_id` = D. Three layers: `OrgCtx.actedBy` is copied by `writeAudit({ctx})`; `withOrg` sets `app.actor_id` and `app.impersonation_id` for the transaction and the columns default to them, so a writer that forgets still records them; the audit insert policy also requires `actor_user_id` to equal that setting, so a row can neither drop nor invent an actor. Refused frozen actions write `impersonation.denied` (class only). Not verified: `writeAudit` internals, and whether the default-from-`current_setting` works as I expect (tests).

### M6. Frozen while acting, blocked, and the other accounts
- **Frozen** (first line `denyWhileActing(ctx)`, a plain refusal): changing or resetting anyone's password (`changePassword`, `resetPassword`), `revokeSessions`, the target's profile, and in Users: add, link, role, active for anyone. Everything else is what X may do (content, grants, connections, datasets, settings).
- **Blocked without extra code, because X's capabilities are used and not D's:** SQL terminal (`terminal.run`), host approvals (`hosts.manage`), system settings (`settings.system`), create/rename/status of accounts (`orgs.manage`), the Managers page, "Log in as" itself (no nesting), customer creation (L2 refuses a non-flagged X). Each gets a test.
- **One account per request:** while acting, `requireOrg` refuses every slug but Y (NotFound) and `listAccessible` returns only Y. The switcher shows just Y; another account means End and a new start.

### M7. How it fits `OrgCtx`
`requireOrg(X, slug)` runs unchanged: X's membership (or the parent rule) gives X's effective role and `isPlatform` is false. `OrgCtx` gets one frozen field `actedBy`. `app.org_id` = Y, `app.user_id` = X, `app.actor_id` = D. Tenant policies need no change. D's platform powers are NOT available while acting; to use them, End first.

### M8. Review checklist (blocking, stage 5f3) and tests
A cookie alone cannot act; every route, page, server action and layout that builds an identity goes through the check (list taken from reading, not assumed); End and expiry are immediate; eligibility is rechecked each request; nested start refused; a source scan proves every function that writes `app_users` or `app_memberships` calls `denyWhileActing` or is listed as exempt; audit columns cannot be forged (policy test); the banner cannot be hidden by content; no cookie value or reason text in logs. Tests: start refused for a developer, a manager, an inactive login, a non-member, a wrong password; expiry and End refuse the next request; D gets own powers back after End with no re-login; every M6 frozen and blocked item; the audit rows carry both ids, also from a writer that omits them; Y's Admin reads them; another account's id is NotFound while acting.
**Not verified:** how `middleware.ts`, `authenticateToken`, the logout route and server actions obtain the user (not read), whether any cache outside `lib/auth.ts` holds identity, and the mock layer's equivalent (the mock grows a simple actedBy).

---
## N. Wialon-style CMS: what we take
| Wialon-style feature | Our answer | Stage |
|---|---|---|
| Account tree, parent sees children | Customers with one level of sub-accounts; the parent's Admin controls children through the effective-role rule, nothing copied | 5d, 5e, 5e2 |
| Status lifecycle | active, suspended, archived (005); suspending a customer closes its sub-accounts; changes are the developer's. A "blocked by manager" status is NOT added: it would need a third state in `requireOrg` that shuts out the customer's own people but not the manager, and a manager blocking a customer they Admin could lock themselves out. It earns its place only with billing | exists; blocked: later |
| One user in several accounts, role in each | Memberships (ruling 4); Admin on A, User on B | exists (005), roles 5b |
| Per-account permissions | Admin/User plus per-file and folder grants "as User / as Admin" | 5b, 5c |
| Impersonation | Developer only, server-side record, 30 minutes, banner, both ids audited (M) | 5f3 |
| Login history | `login_success` and `login_failure` rows exist in the audit log (IP, no account); a readable per-person history needs a decision on who may read account-less rows | later |
| 2FA | TOTP, developers and managers first, also as the step-up for impersonation; not designed here | later |
| Service flags and quotas | Not now (V2) | none |
**Later: billing.** If it comes, it attaches to the account status (a "billing" reason on `suspended`) and a nullable plan reference on a customer. Nothing in this plan blocks that: the tree is one level, status is one column, the audit exists, the manager flag is separate from any plan. The sub-account cap (25) and the manager cap (20) are safety limits, not quotas.
