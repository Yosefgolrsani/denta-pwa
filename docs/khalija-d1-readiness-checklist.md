# Khalija independent D1 — readiness and safe activation checklist

Status: PREPARATION ONLY. No Cloudflare D1 database has been created, no migration has been applied, and no Worker has been deployed from this configuration.

## Current verified repository state

- Dedicated Worker entrypoint: `cloudflare/khalija-worker.js`.
- Dedicated Wrangler config: `wrangler.khalija.jsonc`.
- Required binding name: `KHALIJA_DB`.
- Configured database name placeholder: `khalija-independent`.
- Database ID is deliberately a placeholder: `REPLACE_ONLY_AFTER_APPROVED_DEDICATED_D1_CREATION`.
- Schema file: `cloudflare/d1/khalija/0001_initial_schema.sql`; it is SQLite/D1, not PostgreSQL.
- Worker serves only `/api/khalija/*`; it has no fallback to Denta Worker, Supabase, or Denta/Arianet credentials.
- Health endpoint returns `database_not_bound` until a D1 binding exists. A successful `SELECT 1` would prove connectivity only, not that the schema, OTP, booking, or admin flows are ready.
- OTP delivery is intentionally not connected. The Worker currently passes no `sendOtp` adapter; OTP request must remain unavailable until a separate Khalija-only SMS provider and secret are approved and tested.
- The first-super-admin runbook is a separate, one-time controlled operation and must not be run as part of database creation.

## Mandatory gates before creating D1

1. In Cloudflare, inspect the account's existing D1 database count and free-tier usage. The account's actual remaining capacity is not known from this repository.
2. Confirm that creating one additional D1 stays within the free plan and the owner's total project budget (maximum 200,000 toman). Do not enable Workers Paid or another paid product for this task.
3. Confirm the database name is exactly `khalija-independent` and it is not a Denta, Aghino, or other project's database.
4. Confirm the owner explicitly approves creating this dedicated database. Approval to continue code preparation is not approval to create infrastructure.
5. Before applying schema, review the full migration and take a written record of the empty database identity. Never apply this SQLite file to Supabase/PostgreSQL.

If any gate is uncertain, stop without creating or changing anything.

## Staged activation sequence — each stage requires its own approval

### Stage A — create an empty dedicated D1

- Create exactly one D1 database named `khalija-independent` in the intended Cloudflare account.
- Record its database ID privately in the owner's deployment notes.
- Do not paste the ID into public issues, chat, screenshots, or unrelated project files.
- Do not bind it to `worker.js` or `denta-pwa`.

### Stage B — apply the schema

- Replace only the placeholder database ID in `wrangler.khalija.jsonc` after the actual D1 is verified.
- Review the migration file and execute the D1 migration against the dedicated database only.
- Verify the expected tables, indexes, triggers, and nine seed categories using read-only queries.
- Confirm the database contains no real customer or business records yet.
- Do not import test businesses, Denta records, or Supabase data.

### Stage C — isolated API connectivity

- Deploy only the isolated Worker using `wrangler.khalija.jsonc`, not the shared `wrangler.jsonc` or `worker.js`.
- Bind only `KHALIJA_DB` to the dedicated D1.
- Test `/api/khalija/health`; expect `database_reachable`.
- Verify unrelated paths return 404 and no request reaches Denta endpoints.
- Connectivity success does not mean customer-facing booking or manager login is ready.

### Stage D — auth and SMS (separate approval)

- Select a Khalija-only SMS provider and sender/template. Do not reuse Denta/Arianet credentials or endpoint.
- Add a dedicated `KHALIJA_OTP_HMAC_SECRET` (at least 32 bytes) and a separately reviewed `sendOtp` adapter.
- Test rate limits, single-use OTP, expiry, wrong code, account registration/login, session revocation, and delivery failure.
- Do not turn on public registration until privacy, abuse prevention, and Iranian legal requirements have been reviewed.

### Stage E — admin bootstrap and business testing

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

NOT READY for public launch. The dedicated D1 does not exist yet; its account quota has not been checked; the isolated Worker has not been deployed; SMS delivery is not connected; and the bootstrap runbook has not been executed. The public site remains in maintenance mode until the owner explicitly authorizes a separate release.
