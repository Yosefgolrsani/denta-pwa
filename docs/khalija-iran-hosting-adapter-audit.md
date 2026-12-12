# Khalija Iran Hosting Adapter — technical audit

Status: planning branch only. No provider has been selected, no hosting account or paid resource has been created, no production deployment has occurred, and no customer data may be entered.

## Owner requirements

- Khalija is intended to operate in Iran; customer and business data must be hosted in Iran.
- Preserve the existing Denta Worker, Supabase project, records, credentials, and RLS settings. Do not modify or delete them.
- Keep the dedicated Cloudflare D1 database `khalija-db` empty and unused for real data. Its configured region is Eastern North America and it does not meet the owner's Iran data-location requirement.
- No purchase or recurring commitment without separate approval. Current spending ceiling: 200,000 toman.
- Do not merge this branch, PR #9, or deploy a production site without separate release approval.

## Repository audit (feature branch as inspected)

- `cloudflare/khalija-worker.js` is a Cloudflare Worker entrypoint. It serves `public-khalija/` assets and routes `/api/khalija/*` to the Khalija API.
- `wrangler.khalija.jsonc` binds the Worker to Cloudflare D1 as `KHALIJA_DB`.
- `cloudflare/d1/khalija/0001_initial_schema.sql` is SQLite/D1 SQL, not PostgreSQL SQL.
- Khalija request handlers call the D1 prepared-statement interface repeatedly: `db.prepare(sql).bind(...).first()`, `.all()`, and `.run()`. Some flows also use `db.batch()`.
- Booking handlers rely on SQLite constraints/triggers and affected-row metadata for capacity and rate-limit decisions. A port must preserve atomicity and affected-row semantics; replacing only the connection string is unsafe.
- The API router and domain handlers are relatively separable from the Cloudflare Worker entrypoint. This gives us a path to retain the current UI and business logic while introducing a server runtime/database adapter.
- OTP delivery is not connected. Do not reuse Denta/Arianet secrets or endpoints. SMS must remain unavailable until a Khalija-only provider and adapter are reviewed and separately approved.

## Implemented isolated building blocks (feature branch only)

- `iran-hosting/src/d1-sqlite-adapter.js` provides the tested D1-style SQLite statement surface (`prepare`, `bind`, `first`, `all`, `run`, `batch`).
- `iran-hosting/src/migration-runner.js` applies numbered SQL migrations in transactions, stores SHA-256 checksums, skips unchanged migrations, and rejects edits to already-applied migrations.
- `iran-hosting/src/backup.js` creates a SQLite online backup and verifies it with `PRAGMA integrity_check`. It also provides a conservative retention helper and an explicit one-shot backup-rotation function. The rotation operation creates and verifies a timestamped backup first, then keeps the newest configured number of matching regular files; unrelated files, symlinks, and protected paths are left untouched.
- Tests cover backup creation, restore readability, refusal to target the live database file, retention ordering, unrelated-file preservation, protected-path rejection, and symlink handling.
- CI run #754 passed: all 34 Iran-hosting tests and all 129 existing Khalija tests passed. The one-shot rotation function must still be invoked explicitly; it is not wired to an HTTP server, scheduler, real host, or production service. No automatic backup schedule is active, and no retention count has been approved for production.

## Isolated Node.js host prototype (feature branch only)

- `iran-hosting/src/server.js` serves only the Khalija public asset directory and forwards only `/api/khalija/*` to an explicitly injected API handler.
- It enforces the 16 KiB request-body ceiling, method allowlists, basic browser security headers, no directory listings, and path traversal checks.
- `iran-hosting/src/start.js` is an opt-in bootstrap. It requires an explicit dedicated database path and `KHALIJA_ALLOW_MIGRATIONS=1`; it binds to loopback by default and does not configure a public listener, reverse proxy, TLS, SMS, or Denta credentials.
- Four HTTP-host tests cover static homepage serving, Khalija-only API forwarding, disallowed static methods, and missing files.
- CI runs #723 and #724 passed. This validates the prototype in GitHub's test environment only; it is not deployed and does not prove suitability for a public production server.

### Real API-to-Node integration validation

- Added a Node HTTP integration test that opens a temporary on-disk SQLite database, applies the actual Khalija schema, wraps it with the D1-compatible adapter, composes the actual Khalija API handlers, and serves requests through the isolated Node HTTP host.
- The test verifies a database-backed health response, all 9 seeded public categories, and delivery of the actual Khalija homepage.
- The server's Fetch request bridge was corrected to provide Node's required `duplex: "half"` for streamed request bodies; static host URL construction now uses the validated Host header so same-origin checks compare against the request host.
- Startup now requires an explicit absolute database path containing a Khalija-specific path segment, plus the separate migration opt-in. The API receives the D1-compatible adapter rather than the raw better-sqlite3 connection.
- CI run #734 passed: 23 Iran-hosting tests, including the end-to-end API/Node/SQLite integration; the existing Khalija suite also passed 129 tests. This remains a CI-only integration test, not a deployed service or proof of production readiness.

## Proposed low-cost technical direction (remaining work)

1. Retain the current Cloudflare/D1 branch unchanged as a reference and rollback point.
2. Build an isolated Iranian-hosting adapter branch that runs the Khalija API under a standard Node.js server runtime.
3. First evaluate a local SQLite database on the Iranian server, because the current schema and most SQL are SQLite-oriented. A D1-compatible adapter may reduce changes to the handlers, but must explicitly implement and test `prepare`, parameter binding, `first`, `all`, `run`, `batch`, and result metadata. Do not assume compatibility without tests.
4. If the chosen host or concurrency requirements make SQLite unsuitable, evaluate PostgreSQL as a separate port; do not silently run the current SQLite migration against PostgreSQL.
5. Keep static assets, API, database, backups, logs, and uploaded files on the selected Iranian infrastructure if the owner requires all of them to remain in Iran. Cloudflare may only be retained for DNS/static delivery after actual routing and data paths are verified.
6. Keep the public UI/API contract unchanged where possible so search, manager panel, admin panel, and booking pages do not need an unnecessary redesign.

## Required tests before any production decision

- Run the existing automated test suite against the adapter and the same schema.
- Verify migrations from an empty local test database and repeatable startup.
- Verify rollback and atomicity for multi-statement batches.
- Race multiple booking requests for the last available capacity; never allow overbooking.
- Verify booking cancellation restores capacity exactly once.
- Verify lodging date overlap and hold-expiry behavior.
- Verify session, CSRF, role checks, admin audit, rate limits, and fail-closed behavior.
- Verify backup creation and restore on the selected Iranian provider.
- Verify the provider's written data-center location for primary DB, backups, logs, and file storage before entering real data.

## Explicitly out of scope until separate approval

- Creating or paying for hosting, storage, SMS, or map services.
- Applying the Cloudflare D1 migration or deploying the D1 Worker.
- Editing the existing Denta Worker, Denta Supabase, domain routing, or production DNS.
- Enabling OTP/SMS, public registration, real bookings, or public launch.
- Merging PR #9 or this branch.

## Current decision

Proceed only with isolated compatibility work and automated tests. No production service is ready for public launch.
