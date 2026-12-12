# Khalija independent Cloudflare D1 architecture

> Status: design-only. No D1 database has been created and no SQL in this document has been executed.

## Non-negotiable isolation

- Khalija data must live in a dedicated D1 database. Never point Khalija at Denta's Supabase project or Denta's existing database bindings.
- Keep the existing Denta `SUPABASE_URL`, publishable key, `/api/config`, and `super-admin.html` unchanged.
- Do not add a D1 binding to the shared production Worker configuration until a separately reviewed deployment plan is approved.
- Keep the public production homepage in maintenance mode. Do not merge PR #9 or deploy production without explicit approval.
- D1 Free quotas are account-level/shared. Check current account usage and the effect on Denta/Aghino before creating or using a database. No paid plan or purchase without explicit approval; total Khalija spend ceiling is 200,000 toman.

## Components

1. **Cloudflare Worker API** — validates every request, resolves a server-side session, checks ownership/role, validates inputs, and writes audit events for privileged actions.
2. **Dedicated Khalija D1 database** — SQLite schema in `cloudflare/d1/khalija/0001_initial_schema.sql`.
3. **Static Khalija pages** — remain preview-only until database, authentication, and security tests pass.
4. **External SMS** — optional and disabled by default. SMS is a recurring variable cost and must not be enabled until provider pricing and a strict budget cap are approved.

## Identity and sessions

- Never trust a user ID, role, business ID, or admin flag sent by the browser.
- Generate high-entropy opaque session tokens on the Worker; store only a cryptographic hash in `kh_sessions`. Use Secure, HttpOnly, SameSite cookies and rotate/revoke sessions.
- Store password hashes using a modern password-hashing scheme supported by the Worker runtime; never store plaintext passwords.
- Store only a keyed hash of one-time codes, expire them quickly, cap attempts and resend frequency, and avoid logging codes or tokens.
- SMS delivery must be rate-limited per phone, IP/network signal, and time window. Do not enable SMS until costs are known and approved.

## Authorization model

- **Customer:** may read/update only their own profile and bookings; public business search returns only explicitly public fields.
- **Business owner/manager:** may manage only the business linked to their authenticated membership.
- **Staff:** access is limited to explicit permissions; no access to owner-only finance, identity documents, or unrelated customer data by default.
- **Platform admin:** membership is stored server-side in `kh_admins`; sensitive operations require a reason and append an immutable audit record in `kh_admin_audit_logs`.
- D1 has no PostgreSQL RLS. Every API endpoint must enforce authorization server-side. Do not expose D1 credentials or privileged queries to the browser.

## Booking consistency

### Service slots

The SQLite schema installs triggers that atomically validate capacity and maintain `reserved_count` whenever a booking is inserted, changed, or deleted. A service booking's `availability_id` and `business_id` are immutable after creation; to move a customer, cancel the old booking and create a new one so the two slot counters cannot drift. The Worker must still use an atomic D1 operation/batch, check the result, and handle the explicit `SERVICE_CAPACITY_UNAVAILABLE` error. Do not manually increment the counter in application code. Pending and confirmed bookings consume capacity; cancellation/rejection/expiry releases it exactly once by changing status. Never report success based only on a browser-side availability check.

### Lodging

SQLite triggers check lodging inventory on insert and relevant updates, summing overlapping active reservations against the unit's declared quantity. Overlap condition: existing `check_in < requested_check_out AND check_out > requested_check_in`. Confirmed bookings consume inventory; pending bookings consume inventory only while their hold is unexpired. The Worker must validate dates and counts, use an atomic D1 write, and handle `LODGING_CAPACITY_UNAVAILABLE`.

### Cancellation and expiry

- Change booking status and release capacity in the same transaction.
- Make cancellation idempotent so capacity cannot be released twice.
- Expire temporary lodging holds with a server-side scheduled process or lazy expiry transaction; never trust a client clock.

## Privacy, compliance, and operations

- Store timestamps as UTC ISO-8601 strings; render Persian/Shamsi dates in the UI.
- Store prices as integer toman values, not floating-point numbers.
- Keep identity/license document objects private; store object keys, not public URLs.
- Define retention/deletion rules for personal data and logs; restrict log metadata to non-sensitive operational facts.
- Provide transparent pricing, cancellation/refund terms, complaint/report channels, business license review, and category-specific compliance checks before public launch.
- This is a technical baseline, not a legal opinion. Confirm current Iranian e-commerce, licensing, consumer-protection, tax, and privacy obligations with qualified local counsel before launch.

## API groups to implement after approval

- `POST /api/khalija/auth/register`, `/login`, `/logout`, `/otp/request`, `/otp/verify`
- `GET/POST /api/khalija/businesses`, `PATCH /api/khalija/businesses/:id`
- `GET/POST/PATCH /api/khalija/services` and `/availability`
- `GET /api/khalija/search` (public-field allowlist only)
- `POST /api/khalija/bookings/service`, `/bookings/lodging`; customer and manager booking views
- `POST /api/khalija/reports`
- `/api/khalija/admin/*` for verification, complaints, roles, and audit history

Every endpoint needs method allowlists, content-type and body-size checks, schema validation, rate limits, CSRF protection for cookie-authenticated writes, and safe error responses.

## Pre-creation checklist

- [ ] Inspect Cloudflare account D1/Workers usage and shared quotas.
- [ ] Confirm a dedicated D1 database can be used without affecting existing projects.
- [ ] Confirm total expected spend stays within 200,000 toman; otherwise stop and propose a free alternative.
- [ ] Review schema and transaction behavior with tests on a disposable local SQLite database.
- [ ] Obtain explicit approval before creating D1, setting bindings/secrets, enabling SMS, or deploying.
