# Khalija independent D1 — readiness and safe activation checklist

Status: STAGE A COMPLETE. The owner approved and created an empty dedicated Cloudflare D1 database. No migration has been applied, and no Worker has been deployed from this configuration.

## Owner data-location requirement — Iran

The owner has specified that Khalija is intended to operate in Iran and that Iranian customer data should be hosted in Iran. Cloudflare D1 does not currently offer an Iran or Middle East primary database location; its documented location hints exclude the Middle East, and its supported jurisdiction restrictions are EU, US, and FedRAMP only. Therefore, the existing D1 database in Eastern North America is not an acceptable production database for this requirement.

- Keep `khalija-db` empty and do not apply the schema or store real customer data there.
- Do not create another D1 database expecting an Iran location; Cloudflare's documented D1 location options do not include Iran.
- Before production, evaluate an Iran-based hosting provider with a written data-center location commitment, including database, backups, logs, and file storage.
- Rework the deployment architecture so the customer API and database can run at the selected Iranian provider. Cloudflare may remain for DNS or static delivery only if connectivity, routing, and the actual data path are tested.
- No provider, paid plan, or migration is approved yet. Stay within the owner's 200,000 toman spending ceiling unless separately approved.
- Review applicable Iranian legal, privacy, security, and business requirements before collecting real customer data.

## Current verified Cloudflare state

- Database name: `khalija-db`.
- Database ID: `7a517a38-1de1-45d0-bd5b-72ae72c47f8e`.
- Region shown in Cloudflare: Eastern North America.
- Jurisdiction: None.
- Read replication: disabled.
- Database dashboard showed zero tables, zero queries, zero rows read, and zero rows written immediately after creation.
- Account D1 usage showed 4 of 10 databases and 524.29 kB of 5 GB total storage at the time of the owner's screenshot. Daily usage showed 1 row read of 5 million and 0 rows written of 100,000.
- The account is within the displayed free-tier D1 limits at the time checked. This does not guarantee future usage or prove the whole account has no other paid services.

## Current verified repository state

- Dedicated Worker entrypoint: `cloudflare/khalija-worker.js`.
- Dedicated Wrangler config: `wrangler.khalija.jsonc`.
- Required binding name: `KHALIJA_DB`.
- The isolated config now references `khalija-db` and the verified database ID above.
- Schema file: `cloudflare/d1/khalija/0001_initial_schema.sql`; it is SQLite/D1, not PostgreSQL.
- Worker serves only `/api/khalija/*`; it has no fallback to Denta Worker, Supabase, or Denta/Arianet credentials.
- The isolated Worker has not been deployed. A successful `SELECT 1` would prove connectivity only, not that the schema, OTP, booking, or admin flows are ready.
- Public discovery handlers for active categories, approved-business service slots, and lodging availability are now wired into the isolated API. Report submission is wired for authenticated users with CSRF validation; anonymous complaints are not supported yet and need a deliberate privacy/abuse design before launch.
- The root customer page is wired to the isolated same-origin GET search and POST service/lodging booking endpoints. Booking handlers and capacity triggers exist in code, but no live D1 end-to-end booking test has been performed; do not treat the form as production-ready until that test passes.
- CI run #544 passed after adding the discovery/report handlers and tests. CI also runs SQLite simulations; this is not a live Cloudflare D1 test.
- OTP delivery is intentionally not connected. The Worker currently passes no `sendOtp` adapter; OTP request must remain unavailable until a separate Khalija-only SMS provider and secret are approved and tested.
- The first-super-admin runbook is a separate, one-time controlled operation and must not be run as part of database creation.

## Remaining gates before applying the schema

1. Finish the end-to-end UI/API contract review for public search, map pins, lodging filters, and authenticated complaint submission; decide whether anonymous complaint intake is required.
2. Review the complete migration `cloudflare/d1/khalija/0001_initial_schema.sql` before execution.
3. Confirm the intended data-location and legal/privacy implications. Cloudflare currently shows Eastern North America and no jurisdiction restriction. Do not store real Iranian customer data until this is reviewed.
4. Apply only the D1/SQLite migration to the verified `khalija-db`; never run it against Supabase/PostgreSQL.
5. Verify the expected tables, indexes, triggers, and nine seed categories using read-only queries.
6. Confirm the database contains no real customer or business records yet.

## Staged activation sequence — each later stage requires its own approval

### Stage A — create an empty dedicated D1 — COMPLETE

- The owner explicitly approved one dedicated D1 database.
- Created exactly one D1 database named `khalija-db`.
- Recorded the verified database ID in the isolated Wrangler config.
- No migration was applied and no Worker was deployed.
- The database is not bound to `worker.js` or `denta-pwa`.

### Stage B — apply the schema — NOT STARTED

- Review the migration file and execute the D1 migration against the dedicated database only, after approval.
- Verify the expected tables, indexes, triggers, and nine seed categories using read-only queries.
- Confirm the database contains no real customer or business records yet.
- Do not import test businesses, Denta records, or Supabase data.

### Stage C — isolated API connectivity — NOT STARTED

- Deploy only the isolated Worker using `wrangler.khalija.jsonc`, not the shared `wrangler.jsonc` or `worker.js`.
- Bind only `KHALIJA_DB` to the dedicated D1.
- Test `/api/khalija/health`; expect `database_reachable`.
- Verify unrelated paths return 404 and no request reaches Denta endpoints.
- Connectivity success does not mean customer-facing booking or manager login is ready.

### Stage D — auth and SMS — NOT STARTED; separate approval required

- Select a Khalija-only SMS provider and sender/template. Do not reuse Denta/Arianet credentials or endpoint.
- Add a dedicated `KHALIJA_OTP_HMAC_SECRET` (at least 32 bytes) and a separately reviewed `sendOtp` adapter.
- Test rate limits, single-use OTP, expiry, wrong code, account registration/login, session revocation, and delivery failure.
- Do not turn on public registration until privacy, abuse prevention, and Iranian legal requirements have been reviewed.

### Stage E — admin bootstrap and business testing — NOT STARTED

- Follow `docs/khalija-first-super-admin-bootstrap.md` only after the D1 and auth are verified.
- Require explicit owner approval for the one-time super-admin bootstrap.
- Test business approval, manager/staff permissions, booking privacy, capacity, lodging overlap, reports, and audit logs with synthetic data.
- Remove test records before any public launch.

## Never do these

- Never run Khalija SQLite SQL in the shared Denta Supabase project.
- Never bind Khalija D1 to the shared Denta Worker.
- Never merge PR #9 or deploy the main production site without explicit release approval.
- Never create paid resources, purchase credits, or exceed the 200,000 toman ceiling without explicit approval.
- Never claim that local SQLite tests or GitHub CI prove a real D1 database is operational.

## Current release decision

NOT READY for public launch. The empty dedicated D1 exists and its ID is configured only in the isolated Wrangler config. The schema has not been applied; the isolated Worker has not been deployed; SMS delivery is not connected; and the bootstrap runbook has not been executed. The database region is Eastern North America, so data-location and Iranian privacy/legal implications need review before real user data is stored. The public site remains in maintenance mode until the owner explicitly authorizes a separate release.
