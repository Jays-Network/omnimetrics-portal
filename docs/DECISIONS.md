# Decisions log (R6)

Grafana is a reference, not a target (R5). Any change that alters a number a client or Jay would see must be listed here and ruled by Jay (R6). Until ruled, the default is Grafana's definition. Nothing below is ruled.

Entry format: Grafana behaviour, proposed portal behaviour, effect on counts, status. "Effect on counts" is "not measured" until the side-by-side check at :3000 fills it in. Sources: `docs/PLAN_PHASE2.md` (section refs and open questions Q1 to Q9), `docs/CONTEXT.md`.

Panels: P1 Monthly, P2 Escorts, P3 Heatmap, P4 Active Tracks, P8 Grand Total, P9 Dispatched, P11 Daily, P12 Weekly.

---

## D1. Three different `best_date` rules
- **Status:** open (plan Q1)
- **Grafana behaviour:** Type A (first non-null `COALESCE(intransit_began_date, drc_dispatch_date, ..., sa_dispatch_date, dispatch_date, intransit_date, booking_date)`) in P1 and P9. Type B (earliest valid date of the 11 columns, cast-safe, `> '2010-01-01'`, falling back to `booking_date`) in P11 and P12. Type C (plain `booking_date`) in P8, P4, P2, P3.
- **Proposed portal behaviour:** none yet. Candidate: one shared `best_date` for all trip-count panels so the totals reconcile. Which rule is not proposed here.
- **Effect on counts:** Monthly, Weekly and Daily totals do not reconcile in Grafana today. Size of the gap not measured.
- **Default until ruled:** Grafana's definition per panel.

## D2. Daily and Weekly scope by `mapped_project_name`
- **Status:** open (plan Q2)
- **Grafana behaviour:** P11 and P12 filter on a mapped label (client from `raw_data`; Bridge gives "Steinweg Bridge"), not on raw `folder_name`. This is the CASE that R2 says is wrong for FQM and Glencore.
- **Proposed portal behaviour:** scope by raw `folder_name` (CLAUDE.md hard rule: folder first), keep their client exclusions.
- **Effect on counts:** differs wherever the client differs from the folder. Includes the FQM (7,260) and Glencore (53) Bridge-labelled rows. Not measured per panel.
- **Default until ruled:** Grafana's definition. Note this conflicts with the "folder_name first" hard rule and R2, so building it needs Jay's call before Step 3 code for P11/P12.

## D3. Moxico branch in Monthly and Dispatched
- **Status:** open (plan Q3, CONTEXT Q3)
- **Grafana behaviour:** P1 and P9 map the Glencore sheet "Moxico Mine- Zambia" to its own label, so it can be selected separately from Glencore.
- **Proposed portal behaviour:** scope by raw `folder_name` only. Selecting `Glencore` includes the Moxico rows, with no separate Moxico option.
- **Effect on counts:** Moxico rows 819. Glencore totals include them under the portal rule. A Moxico selection returns them in Grafana and nothing in the portal.
- **Default until ruled:** Grafana's definition.

## D4. Cross border Archives branch in Monthly and Dispatched
- **Status:** open (plan Q4)
- **Grafana behaviour:** P1 and P9 also include rows from `%Cross border Archives%` folders or sheets, matched by client-derived label.
- **Proposed portal behaviour:** drop the branch. Raw-folder scoping cannot express it and "folder_name first" would exclude those rows anyway.
- **Effect on counts:** rows in Cross border Archives folders disappear from P1 and P9 when a project is selected. Not measured.
- **Default until ruled:** Grafana's definition (keep the branch).

## D5. What "All" means
- **Status:** open (plan Q5, CONTEXT 6.1)
- **Grafana behaviour:** `$projects` has `includeAll` and no `allValue`, so `'All' IN ($projects)` is probably never true. "All" expands to the dropdown labels, which exclude `%Old%`, `%Archive%`, GDG, Suleman Roadway Logistics, Trafalgar, Workspace Root and WorldRisk Contractors. In panels that filter on raw `folder_name`, folders whose label differs are also dropped. To be confirmed at :3000.
- **Proposed portal behaviour:** "All" = the user's whole allowed set of raw folders, minus the dropdown exclusions and `test sheets` (R1). Never "no filter".
- **Effect on counts:** differs wherever a raw folder is hidden by a label mapping. Not measured.
- **Default until ruled:** Grafana's behaviour as confirmed at :3000.

## D6. Active Tracks 30 days vs Grand Total 60 days
- **Status:** open (plan Q9; R4 settles the Grand Total window only)
- **Grafana behaviour:** P8 uses `booking_date >= CURRENT_DATE - INTERVAL '60 day'` (R4). P4 uses 30 days. Both comments say 90.
- **Proposed portal behaviour:** none yet. Candidate: one window for both, so the Active Tracks bars add up to Grand Total (CONTEXT 3.13 parity lesson).
- **Effect on counts:** the sum of the Active Tracks bars is lower than Grand Total today. Size not measured.
- **Default until ruled:** Grafana's definition (60 days for P8, 30 days for P4).

## D7. Sheet exclusion lists differ between panels
- **Status:** open (plan Q9, CONTEXT 3.12)
- **Grafana behaviour:** each panel has its own list (matrix in PLAN_PHASE2 section 0). P4 adds `Convoy breaks` and lacks `SRL Tracking Sheet` compared with P8. P9 and P1 exclude exact `Reload invoicing Sheet`. P11 and P12 add `invoicing` and the client exclusions Aquarius / RELOAD ZLT. P3 excludes only `Invoice`. P2 has a shorter list.
- **Proposed portal behaviour:** none yet. Candidate: one shared list with per-panel additions only where justified.
- **Effect on counts:** P8 and P4 differ by the `Convoy breaks` and `SRL Tracking Sheet` rows. Not measured.
- **Default until ruled:** Grafana's definition, one named constant per panel.

## D8. `loading_location` used in the destination country block
- **Status:** open (plan Q8)
- **Grafana behaviour:** copy-paste slips in the destination country CASE. `%Mikas%` (DRC) and `%Palapye%` (Botswana) test `loading_location` instead of `offloading_location` in P1, P9, P11, P12 (P2 is correct). `%Weinert%` (South Africa) does the same in P11 and P12.
- **Proposed portal behaviour:** test `offloading_location` for all three keywords.
- **Effect on counts:** trips to Mikas, Palapye and Weinert are assigned to the wrong destination country, so country-filtered counts change. Not measured.
- **Default until ruled:** Grafana's definition via per-panel quirk flags.

## D9. Two country semantics
- **Status:** open (plan Q7)
- **Grafana behaviour:** P8 and P4 filter country on the `current_location` CASE. The other panels filter on `origin_country` / `dest_country` (route). The value `Other` appears in the CASE but cannot be selected in the dropdown.
- **Proposed portal behaviour:** none yet. Candidate: label the two meanings plainly in the UI, and make `Other` selectable.
- **Effect on counts:** the same country selection means "trucks now in X" in one panel and "trips to or from X" in another. Not measured.
- **Default until ruled:** Grafana's definition.

## D10. Default time range and timezone
- **Status:** open (plan Q6)
- **Grafana behaviour:** default range `now-6h` applied to a date column (`best_date` or `booking_date`), in browser time. P8, P4 and P3 ignore the range.
- **Proposed portal behaviour:** none yet. A 6-hour range on a date column is not meaningful, so a day-based default is likely, but the range and timezone are Jay's call.
- **Effect on counts:** every range-driven panel (P1, P2, P9, P11, P12) at first load.
- **Default until ruled:** Grafana's definition (`now-6h`, browser time), unless Jay names a range before Step 4.

## D11. Generic datasets: base exclusions and "All"
- **Status:** proposed (docs/PLAN_DATA.md Q2), not ruled
- **Grafana behaviour:** no equivalent (every Grafana panel has its own SQL). Most Tracking Sheets panels also drop `workspace_name = 'WorldRisk Contractors'` (and NULL workspaces); some drop `%ZZZ Archive%` folders (PLAN_PHASE2 section 0).
- **Proposed portal behaviour:** generic datasets exclude only `test sheets` (R1). "All" = every folder the user may see. Named Grafana-parity datasets keep each panel's own exclusions.
- **Effect on counts:** generic row counts are higher than the matching Grafana panels. Not measured.
- **Default until ruled:** no generic dataset runs on real data.

## D12. Time ranges on date-only columns (generic datasets)
- **Status:** proposed (docs/PLAN_DATA.md Q6), not ruled; related to D10
- **Grafana behaviour:** `$__timeFilter` compares a date column with timestamps in the browser's time zone.
- **Proposed portal behaviour:** none yet. Candidate: whole days in Africa/Johannesburg, both ends included.
- **Effect on counts:** rows on the first and last day of a range can be counted differently. Not measured.
- **Default until ruled:** Grafana's behaviour.

## M5 access rules (stage 2a, 2026-11-26; portal content only, no tracking number changes)
Made while building the pg layer; Jay to confirm or overrule before the cut-over.
- Builders and viewers are **default deny** (PLAN_BUILDER 3.1): they see only what a grant covers, plus the folder names leading to it. The mock showed them everything, so after the cut-over they see nothing until grants exist.
- The **nearest** grant wins (node, folders upwards, organisation-wide), so a grant can narrow. A viewer never exceeds view. `manage` gives a builder nothing beyond `edit`: only org admins and the director change grants.
- Deleting a folder needs edit access on everything live inside it, so a narrowed item cannot be deleted through its parent.
- A suspended or archived organisation is closed to everyone, the director included (the mock still lets the director in).

## M5 stage 2b decisions (2026-11-26; accounts and portal content only, no tracking number changes)
Made while building; Jay to confirm or overrule before the cut-over.
- **S1.** A login created from the portal gets legacy `app_users.role = 'viewer'`, whatever its organisation role. The legacy column still means "global admin, unfiltered" to `loadUser` (and director to the mock); the organisation role lives only in the membership.
- **S2.** An org admin cannot reset the password of a login that also has a membership (active or not) in another organisation: they could sign in as it and enter that organisation. The director can. Answering this needs one yes/no read over the platform role.
- **S3.** Nobody resets their own password through the admin screen (it would skip the current-password check).
- **S4.** New passwords: 12 characters minimum as before, and at most 72 bytes (bcrypt ignores the rest; the login form also stops at 128 characters).
- **S5.** Username and email conflicts are checked case-insensitively, with one message for all cases, "already a member" included.
- **S6.** An organisation admin still sees their OWN organisation's profile (read over the tenant path); listing all, creating and updating are director only.
- **S7.** Platform actions on one organisation (create, update, link) are audited with that organisation's `org_id`, so its admins can see them; system settings and password changes have `org_id` NULL. User-scope settings are not audited.
- **S8.** Platform admins' memberships cannot be changed or reset through the portal by anyone.
- **S9.** `loadUser` no longer reads `app_user_projects`: non-admins get `allowed_projects = []`, the legacy admin keeps `null`. Nothing renders tracking data from it yet.
- **S10.** Until 009 is applied, login events are still written in the 001 shape (address inside `detail`), so no audit is lost.
- **S11.** The audit address comes from `X-Real-IP` only. The login rate limiter is unchanged (it still falls back to `X-Forwarded-For`).

## M5 stage 2c decisions (2026-11-27; accounts and sessions only, no tracking number changes)
Made while building; Jay to confirm or overrule before the cut-over.
- **C1.** `SESSION_VERSION` is on only when it is exactly `1`.
- **C2.** A session re-issued after a password change or "sign out everywhere" keeps its original expiry: neither action extends a session.
- **C3.** "Sign out everywhere" is `account.revokeSessions` (`op: "revoke_all"`). With the flag off it is refused with a message, not an error. Revoking ONE session (`account.revoke`) and the session list stay not implemented in pg (no schema). No button for it was added to My account.
- **C4.** Password attempt limits are keyed by the signed-in person doing the attempt (not the reset target) plus client IP, 5 failures in 15 minutes. Change: only a wrong current password counts. Reset: every refusal counts (not found, forbidden, own login).
- **C5.** The client IP for those limits comes from the same function as login (`X-Real-IP`, else `X-Forwarded-For`).
- **C6.** With the flag on, a user load that was already in flight when the user cache was invalidated is not cached, so a bump cannot be undone by an older read.
- **C7.** The one-time password panel closes on Done or Escape, not on a click outside; leaving the page drops it. Where the clipboard API is missing (plain http) Copy selects the field and tries the older copy command, and says so if that fails.
- **C8.** The test database rebuild sets new random passwords every run and writes them to `apps/web/.env.test`; `portal_test_owner` gets none.
- **C9.** The checklist no longer asks to re-run 009 as an idempotency check: it is run once.

## M5 stage 3 decisions (2026-11-27; integrations only, no tracking number changes)
Made while building; Jay to confirm or overrule before the cut-over.
- **I1.** `connectors.ts` defined no credential fields. A stored credential is now `{username, password}` (`StoredCredentialSchema`). The input keeps `credentials` (the password) and gains an optional `username`; the form has a "Database user" field.
- **I2.** AAD is `omni:integration:v1:<orgId>:<integrationId>` (as specified for this stage). PLAN_BUILDER section 5 and the comment in 007 still say `org_id|integration_id|key_id` and `lib/integrations/secrets.ts`; the code is `lib/integrations/crypto.ts`.
- **I3.** No column holds the last connection test (007): it is read from the newest `integration.test` audit row. Editing a connection does not reset it (as the mock).
- **I4.** Changing host, port or database needs the credential again, in the mock too. Changing only the SSL mode does not (open question).
- **I5.** Every save is checked against the allowed hosts, not only creates and moves (as the mock). Hosts with `:`, `,`, `/` or spaces are never connected to (so no IPv6 literals).
- **I6.** A managed (`env:`) source takes only user and password from its variable; host, port, database and SSL mode come from the row, which is what the allowlist covers.
- **I7.** A disabled row tests as `not_allowed`; a row without a credential, or one that cannot be decrypted, as `other`.
- **I8.** Connection tests: 10 per minute per organisation and integration in pg, every attempt counted. The mock keeps its 5 per minute per person.
- **I9.** Builders and viewers get `not_found` from every pg function; the mock still answers `forbidden` (routes answer 404 either way).
- **I10.** pg never returns a key id; the screen shows it only when one is sent. `usedBy` is 0 until datasets exist.
- **I11.** Delete removes the datasets over the integration (007 cascade), matching the mock deleting a connection that is in use.
- **I12.** Removing an allowed host is refused while any organisation has a stored integration on it. The platform role cannot read `app_integrations`, so the director's check counts organisation by organisation over `portal_app` and uses only the number.
- **I13.** Hosts added through the app are global and stored in lower case.
- **I14.** Audit detail keeps yes/no values under secret-looking names (`credentialReplaced`); strings and objects under them are still redacted.
- **I15.** PLAN_BUILDER's DNS pinning and private-range rejection are NOT built: the exact allowlisted host is the control.

## Portal database (Jay's ruling, 2026-11-27)
**`jaysnet_data` is an EXTERNAL data source, like any client's database. The portal only READS from it, only through integrations (managed `env:` sources or stored credentials). The portal's own tables (all `app_*` tables) live in a SEPARATE database. Nothing in the portal is built around `jaysnet_data`. The only objects we ever create in `jaysnet_data` are the read-only reader roles and their SELECT grants (migration 004).**
- Supersedes every earlier statement that the portal's tables are in `jaysnet_data` or that `jaysnet_admin` owns them (CLAUDE.md, README, the architecture brief, CONTEXT section 7, PLAN_BUILDER section 5 "Local source" and its risk list).
- Names: database `omnimetrics_portal`, owner `portal_owner` (migration headers; psql variables `portal_db`, `source_db`).
- The `app_*` tables created in `jaysnet_data` in Phase 1 stay there untouched (rollback path) until a separate, explicit drop.
- No number changes. Not applied yet: M5_APPLY_CHECKLIST section 0A.

## M5 stage 3b decisions (2026-11-27; no tracking number changes)
Made while building; Jay to confirm or overrule before the cut-over.
- **P1.** Migrations are re-pointed only (proved by `db/test/check_migrations_mechanical.sh.example`). No executable statement names the owner role, so `owner_role` appears in headers and commands only, not as a psql variable in SQL.
- **P2.** `portal_app` exists already (roles are cluster-wide), so 003 cannot run unchanged on the new database; the checklist gives its other statements by hand (same for 003b).
- **P3.** Stored integrations (create, update, test) never target loopback, unspecified, link-local, `fd00:ec2::254`, or the host of `DATABASE_URL` / `DATABASE_URL_PLATFORM`, on any port or database. Added beyond the list asked for: this server's own network addresses (otherwise its LAN IP reaches the same local database) and the IPv6 metadata address. Managed rows are exempt. Only the app enforces this.
- **P4.** At test time the host is resolved once; any forbidden address refuses; the connection goes to the checked address (IPv4 first, no fallback to another) with the TLS server name set to the configured host. If the portal database's host cannot be resolved, stored tests are refused. Supersedes the "NOT built" part of I15 for DNS pinning; other private ranges are still allowed when the host is on the allowlist.
- **P5.** Changing host, port, database or SSL mode needs the credential again (pg and mock). Supersedes I4.
- **P6.** Tests: 10 per minute per integration and 20 per minute per organisation (pg). A refused test uses no quota. The mock keeps its 5 per minute per person. Extends I8.
- **P7.** `verify-ca` is offered in the form. Screens hide mock-only wording on pg.
- **P8. OPEN.** The Organisations screen shows 0 integrations (and dashboards) in pg: the platform role has no grant on them (010). Needs a grant decision; unchanged.

## M5 stage 4b decisions (2026-12-08; datasets, catalogue and rules; no tracking number changes)
Jay's ruling overrides PLAN_DATA: the platform is generic; nothing in `lib/datasets/` or the core names a column, table, folder, client or rule of any one data source (a test greps for it); no pack, no code registry of base filters. Made while building; Jay to confirm or overrule.
- **S1.** `base_filter_ref` stays in the table (007) and is UNUSED by the application. Dataset facts are data (013): `stored_timezone`, `synced_at`. (The scope and exclusion parts, `scope_column` and `row_rules`, are SUPERSEDED by T1.)
- **S2. SUPERSEDED by T1.** A dataset with no `scope_column` is runnable by admins and the director only. Builders and viewers get the same answer as for a dataset that does not exist (catalogue and, in 4c, the executor).
- **S3. CHANGED by T3** (organisation admins may manage, for their own organisation). Was: dataset management is the new capability `datasets.manage`, held by the director only. EVERY other caller, including organisation admins, gets `not_found` from every manage function in pg and in the mock (routes answer 404). Builders and viewers reach the catalogue only (own role's view).
- **S4. SUPERSEDED by T1.** Rules are `{column, op: in|not_in, values, ci}`: at most 20 rules, 1 to 200 values of 1 to 200 characters (trimmed). Values are data; no SQL text is stored or accepted. A rule needs at least one value. The shape is also enforced by 013's CHECKs (array, at most 20).
- **S5. SUPERSEDED by T1.** Rules and the scope column may only name LISTED, healthy text columns of the dataset. json, array, number, unlisted, missing, changed and unknown columns all give one generic error. Rules are validated only when a save touches the scope column or the rules, so a rename never fails because the source moved.
- **S6. SUPERSEDED by T1.** A listed column cannot be unlisted, and a changed type cannot be accepted, while a rule or the scope column uses it.
- **S7.** `stored_timezone` must be an IANA name from `Intl.supportedValuesOf("timeZone")` or exactly `UTC` (the list does not include it). Default `UTC`.
- **S8.** Sync reads only `information_schema.columns` for the one allowlisted relation (parameterised, read-only, 5 s timeouts, one connection) through the connection test's machinery (`prepareTarget`); no row of data. Errors use the connection test's category sentences only. Rate limit: 10 syncs per minute per dataset.
- **S9.** Type map: text, number, boolean, date, timestamp, json; uuid and citext are text; any array type is `array` (display only, like json); anything else is `unsupported` and cannot be listed (CHECK). NO default by column name: every column arrives proposed and NOT listed, labelled by its own name. Column names that do not fit the 007 identifier CHECK are skipped and counted.
- **S10.** A listed column that disappears is `missing`; one whose type changed is `changed` ("source changed"). Either leaves the catalogue until fixed (the part about rule validation is superseded by T1). Re-listing a changed column accepts the new type (and clears "can be summed" if it is no longer a number).
- **S11.** The catalogue holds only listed, healthy, text/number/boolean/date/timestamp fields the role may see. Hidden means gone: a hidden field, an unlisted field and an unknown one give the same builder error in every position. The director is never hidden from.
- **S12.** The panel's dataset is its own `dataset`, or the only dataset in the catalogue. A dropdown variable names its dataset: required by the editor's catalogue-aware schema, optional in the plain `VariableSchema` so old saved dashboards still load. Saving does NOT yet check field names against the catalogue on the server (4c). Saved specs with the old mock names fail with "unknown field" in pg mode (accepted).
- **S13.** Exactly one of relation and named query. Named queries are refused with "not available yet". The relation must equal an entry of the integration's allowlist exactly, on create and again on sync. The integration must belong to the organisation (composite FK 007, also tested with direct portal_app SQL).
- **S14.** Audit (`dataset.create/update/delete/fields/sync`) is written in the same transaction and names changed fields only, never labels (the mention of rule values is superseded by T1).
- **S15.** 013 adds beyond the brief: `app_datasets.synced_at`; `app_dataset_fields.listed` (existing rows stay listed, new rows default to not listed), `source_type`, `missing`; the field type CHECK also allows `array` and `unsupported`; `listed` cannot be true for `unsupported`. No grants are needed (010's table-level grants cover the columns); 013 asserts them.
- **S16.** The mock seed changes the seeded WorldRisk-slot connection's relation list to `reporting.mock_units` and seeds one generic dataset from the old mock field list, so builder tests and screens keep working.

## M5 stage 4b-simplify decisions (2026-12-09; Jay's rulings; no tracking number changes)
These override PLAN_DATA and S1 to S16 where they differ. S1 and S7 to S16 still stand, except where they mention rules or the scope column.
- **T1.** The platform only connects to a source, reads it, lets people build dashboards on it and share them. Filters and definitions ("exclude test sheets", "only one client's rows") are made PER DASHBOARD by the person building it in the editor. There are NO dataset-level rules, NO scope column, NO locked filters. Removed: `RowRule`, `scopeColumn`, `rowRules`, `checkRules`, `ruleColumns`, `runnableFor`, `USED_BY_RULE`, `BAD_RULES`, `BAD_COLUMN`, the "used by a rule" refusal, and the rules part of the Datasets screen. 013 (not applied anywhere real) was edited in place: no `scope_column`, no `row_rules`, no CHECKs for them. Supersedes S2, S4, S5, S6.
- **T2.** `DatasetPatch` is `label`, `hiddenRoles`, `storedTimezone` (strict: any other key is refused). `stored_timezone` stays as a plain per-dataset fact about how the source stores timestamps (default UTC, validated as in S7). `base_filter_ref` stays unused (S1).
- **T3.** `datasets.manage` is held by organisation ADMINS (for their own organisation) and by the director (platform admin), who manages datasets in every organisation. Builders and viewers get `not_found` from every manage function (pg and mock; routes answer 404). An admin of organisation B meets organisation A's dataset ids as ids that do not exist, in every function. `integrations.manage` and `hosts.manage` are unchanged.
- **T4.** The catalogue: a dataset is visible to a role unless `hiddenRoles` hides it (the director is never hidden from). Fields as in S11: listed, healthy, usable type, not hidden for the role. There is no "runnable" test beyond that.
- **T5.** The future executor (4c) applies ONLY the filters of the saved dashboard spec, plus the always-on server-side limits (allowed columns of the catalogue, statement timeout, row limit). Nothing is added from the dataset.
- **T6.** Not in this stage: roles (admin/builder/viewer to admin/user), sub-accounts, permissions, memberships, grants, the compiler, the executor. Role names in `hiddenRoles` are unchanged.
- **T7.** Tests removed or reduced with the features they covered are listed in docs/PROGRESS.md.

## M5 stage 5a-final decisions (2026-12-09; Jay's rulings; design only, nothing built or applied; no tracking number changes)
Full design in docs/PLAN_ACCOUNTS.md (sections J and K).
- **U1.** A User may hold an "as Admin" (edit) grant on one file or folder: edit there and below only; no granting, no users, connections or datasets.
- **U2.** A top-account Admin may create sub-accounts (cap 25 per top, audited). One level only.
- **U3.** Suspending or archiving a top account closes its sub-accounts.
- **U4.** Self-service connection = public host + TLS required (`require` or stronger) + a port allowed by the integration KIND (each kind declares its own ports; no global port list). Anything else is a developer request. `require` encrypts but does not verify the other end; "verify certificate" is a later option.
- **U5.** An existing login in a second account is developer-only, plus a top Admin may add people already in their own tree to another sub-account of that tree.
- **U6.** On screen "Account" (code keeps org); today's "Accounts" tab becomes "Logins". The Admin area becomes the CMS ("Customer Management").
- **U7.** `app_user_projects` stays until the data stage. The query compiler and executor (4c/4d) must NEVER read `app_user_projects` or `allowed_projects`; both are retired in the data stage. A combined audit log across sub-accounts is deferred.

## M5 stage 5a-CMS decisions (2026-12-09; Jay's rulings; design only, nothing built or applied; no tracking number changes)
Full design in docs/PLAN_ACCOUNTS.md (sections 0, E, K, L, M, N).
- **V1.** The tree stays one level deep. Each client has its OWN top account, a **customer**, with optional sub-accounts. Customers are managed by Jay (the developer) or by **customer managers**, people under him with extra rights to manage customers. Changes U2's "developer creates top accounts" (see V6).
- **V2.** No billing for now: no plans, quotas, ledger, invoices or auto-blocking are designed. One "Later: billing" note says where it could attach. The sub-account cap (25) and the manager cap (20) are safety limits only.
- **V3.** Impersonation ("log in as") is developer only. Recommended design: a server-side record checked on every request (not a token claim), 30 minutes fixed, reason and password at the start, a banner on every screen, an end button, audit rows with both ids, not usable on developers or customer managers, the actor cannot change the target's password, sessions or role (and no one's users or roles) while acting; SQL terminal, host approvals and system settings stay blocked because the target's capabilities are used. Own stage (5f3) with a blocking security review. Open: CM7.
- **V4.** Wording: the CMS says "Customers" (top accounts) and "Sub-accounts"; "Account" stays the general word in code and on Users and Access. Amends U6 / Q6.
- **V5.** Reference model: a Wialon-style CMS. Taken: account tree, cross-account users, per-account permissions, audit, impersonation; later: login history, 2FA; not now: service flags, quotas, billing. A "blocked by manager" status is not added (it earns its place only with billing).
- **V6.** Customer manager: a login flagged by the developer only (new flag and cap on `app_users`, written only by a developer-only database function, never by the app on its own). It may create a customer through one `SECURITY DEFINER` function and becomes its first Admin; otherwise it has exactly the rights of an ordinary Admin on each customer where it holds an Admin membership. It cannot see other customers, approve hosts, change system settings, use the terminal, impersonate, flag people or change the platform flag. Chosen over an assignment table: one rule for who can enter an account, and the client sees and controls the manager's access. A login flagged as manager can be reset only by the developer. Open: CM4 to CM6, CM8.

## M5 stage 5b decisions (2026-12-09; Jay's rulings on PLAN_ACCOUNTS J, K6, L, M; no tracking number changes)
All open questions answered "as recommended" in docs/PLAN_ACCOUNTS.md.
- **W1.** Q1 to Q7 as recommended (section J; U1 to U7 stand): a User may hold an "as Admin" (edit) grant on a node (edit there and below, nothing else); sub-accounts cap 25; a suspended or archived top closes its sub-accounts; self-service host rule (F2); a login in a second account is developer-only (plus within a tree); "Customers" and "Sub-accounts" in the CMS, "Logins" tab; `app_user_projects` stays and the compiler never reads it.
- **W2.** CM1 to CM3: Connections and Datasets live inside the CMS; the personal page becomes "My profile"; one CMS tab replaces "Integrations" and "Admin" (top bar: Dashboards, CMS, Settings).
- **W3.** CM4: a customer manager sees only the customers they are an Admin of.
- **W4.** CM5: a customer's Admins may remove or demote the manager; a manager may leave a customer only while another active Admin remains.
- **W5.** CM6: a manager may create at most 20 customers (counted over customers they created; the developer can raise it per manager). A safety limit, not a quota.
- **W6.** CM7: the impersonation target sees nothing live; the account's Admins see "Platform support" start and end rows (and every action in between) in the Activity tab.
- **W7.** CM8: unflagging or deactivating a manager who is the only Admin of a customer warns and lists the orphans; it does not block.
- **W8.** Build order: 5b, 5c, 5d, 5e, 5g, then the query compiler and executor (4c/4d) and the cut-over; the CMS shell, hosts, managers and impersonation come AFTER the cut-over.

## M5 stage 5b decisions (made while building; Jay to confirm or overrule)
- **X1.** `lib/queries/filters.ts` was dead (imported only by its own test; searched apps and packages, static and dynamic) and read the global role, so it and `tests/filters.test.ts` were deleted. `packages/types/worldrisk.ts` is left alone.
- **X2.** The login row's legacy `app_users.role` is never read for access. `User` has no `role`. `allowed_projects` on `User` is now always `[]` (it was `null` for a legacy admin); nothing live reads it.
- **X3.** Migration 014 maps only downwards: builder and viewer become user; `admin` is never produced from another value. A dataset or field hidden from builder OR viewer becomes hidden from user (nobody sees more). A viewer's edit/manage grant becomes view, a builder's manage becomes edit (no grant gets wider).

## M5 stage 5c decisions (2026-12-10; made in the stage brief; Jay may veto; no tracking number changes)
- **Y1.** New grants are to one member (user id in the API, username on screen), kind "user" only. No role or group grants. The row "<Account> admins: everything" is derived, display only.
- **Y2.** A User holding an edit grant may READ the access list of their node (read-only, no member picker). Others see only their own level. Account-wide and per-person lists are Admin-only.
- **Y3.** Admins never get stored grant rows. Storing a grant for an Admin member is refused with a plain message; their access page says "Admin: everything". (Rows a person held before being promoted are deleted on promotion, audited: one grant.change row each. A later demotion starts from no access.)
- **Y4.** A suspended member may hold grants (they apply again on reactivation). A target who is not a member of this account is refused with the same text whether or not that login exists elsewhere.
- **Y5.** A soft-deleted node cannot be granted on (not_found). Saving a person's access keeps their grants on deleted nodes, so a restore returns the same access.

## M5 stage 5d decisions (2026-12-17; made in the stage brief; Jay may veto Z1; no tracking number changes)
- **Z1.** The sub-account cap is a column, `app_orgs.sub_account_cap smallint NOT NULL DEFAULT 25` (0 to 100), meaningful for top accounts. The platform role (developer) may change it; `portal_app` may not. Archived sub-accounts do not count towards the cap; suspended ones do. Only an explicit Admin membership in the top can call `app_create_sub_account` (the developer flag alone cannot).
- **Z2.** `app_create_sub_account` writes no audit row. The app writes it in 5e, in the new account's context. `app_effective_role` is NULL for EVERYONE, the developer included, when the account is not usable; for a usable account it answers only about `app.user_id` (another person: NULL, except the developer's 'admin'). EXECUTE: `portal_app` only.
- **Z3.** `app_orgs.tier` keeps `DEFAULT 1`, so the existing platform create path (which names no tier) is unchanged. A row without a parent is a top account. `tier` is limited to 1 or 2 by CHECK (`app_orgs_tier_value`).
