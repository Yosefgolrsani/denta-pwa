# Khalija D1 API migration plan

> Status: implementation plan only. No D1 database, binding, secret, production route, or production deployment has been created or changed.

## Safety boundaries

- Work only on `khalija/complete-admin-and-platform`.
- Do not change `/api/config`, Denta Supabase variables, `super-admin.html`, or existing Denta/Aghino/AmlakYar data.
- Do not add a D1 binding to the shared Worker config until account-level quota impact and the 200,000 toman total budget are checked and the owner explicitly approves.
- Do not use the Denta Supabase project for Khalija.
- Do not merge PR #9 or deploy production. Keep the public homepage in maintenance mode.
- D1 has no PostgreSQL RLS. Every private read/write must be authorized by the Worker using a server-verified session and a database membership/role check.

## Current frontend dependency inventory

| Page | Current backend dependency | Replacement scope |
|---|---|---|
| `khalija-business-register.html` | `khalija_register_business` RPC and Supabase session | Authenticated business registration API |
| `khalija-manager-login.html` | Supabase SMS OTP/password login and direct membership lookups | Khalija-owned OTP/password auth, session cookie, membership summary |
| `khalija-customer.html` | Category/availability reads; service and lodging search, bookings and reports RPCs | Public search API, guest booking API, report API |
| `khalija-business-panel.html` | Business profile, service/availability/lodging/member/booking reads and writes | Owner/manager/staff scoped APIs |
| `khalija-admin.html` | Admin check, dashboard, business review, bookings, capacities, members, audit and reports RPCs | Admin-only API with reasoned actions and audit records |

## API contract by workflow

### Authentication and identity

- `POST /api/khalija/auth/otp/request` — validate Iranian mobile format, apply per-phone/IP throttles, create a short-lived challenge, and only then call an approved SMS provider.
- `POST /api/khalija/auth/otp/verify` — verify a challenge with bounded attempts and create a high-entropy server session.
- `POST /api/khalija/auth/login` — password login only after a password-hashing and recovery design is reviewed.
- `POST /api/khalija/auth/logout` — revoke the current session.
- `GET /api/khalija/auth/me` — return the minimum current-user and role summary.
- Browser receives only an opaque Secure, HttpOnly, SameSite cookie; never a D1 credential or admin flag.

### Public discovery and customer bookings

- `GET /api/khalija/categories`
- `GET /api/khalija/search/services` — approved businesses, active services and future open availability; strict public-field allowlist.
- `GET /api/khalija/search/lodging` — approved active lodging units with date-overlap availability.
- `POST /api/khalija/bookings/service` — validate customer data and quantity; use atomic D1 write and capacity trigger.
- `POST /api/khalija/bookings/lodging` — validate dates, guests and inventory; create bounded temporary hold.
- `POST /api/khalija/reports` — accept complaint/fraud/safety/license/content reports with length limits and rate limits.
- Public discovery does not require forced account creation. Guest bookings use a verified contact and opaque booking reference; private booking details must not be publicly retrievable by guessing that reference.

### Business owner, manager and staff

- `POST /api/khalija/businesses` — create a pending business for the authenticated user; enforce one business per owner unless policy explicitly changes.
- `GET/PATCH /api/khalija/businesses/:businessId` — require owner/manager membership; whitelist editable fields.
- `GET/POST /api/khalija/businesses/:businessId/services`
- `GET/POST/PATCH /api/khalija/businesses/:businessId/availability`
- `GET/POST/PATCH /api/khalija/businesses/:businessId/lodging-units`
- `GET /api/khalija/businesses/:businessId/bookings` — manager may access approved customer details; staff receives schedule-only fields unless an explicit permission is granted.
- `PATCH /api/khalija/bookings/:bookingId/status` — owner/manager scoped; idempotent cancellation and atomic capacity release.
- `GET/POST /api/khalija/businesses/:businessId/members` — role and permission changes require owner/manager authorization and audit logging.
- `PATCH /api/khalija/businesses/:businessId/location` — validate latitude/longitude and business ownership.

### Platform administration

- `GET /api/khalija/admin/dashboard`
- `GET /api/khalija/admin/businesses`
- `GET /api/khalija/admin/bookings`
- `GET /api/khalija/admin/availability`
- `GET /api/khalija/admin/members`
- `GET /api/khalija/admin/reports`
- `GET /api/khalija/admin/audit-logs`
- `PATCH /api/khalija/admin/businesses/:id/review`
- `PATCH /api/khalija/admin/bookings/:id/status`
- `PATCH /api/khalija/admin/members/:id/role`
- `PATCH /api/khalija/admin/reports/:id/status`

Every privileged admin action requires server-side role validation, a reason where appropriate, and an audit event. Admin bootstrap must be a one-time controlled operation and must not be exposed as a public API.

## Shared API security requirements

1. Allowlist HTTP methods and routes; return JSON errors without SQL/internal details.
2. Require `application/json` and enforce small request-body limits before parsing.
3. Validate all IDs, strings, phone numbers, dates, counts, prices and enum values server-side.
4. Use prepared/bound SQL parameters only; never interpolate user input into SQL.
5. Authenticate using a hashed opaque session token; rotate and revoke sessions; apply idle and absolute expiry.
6. Check account status, business membership and role on every private request. Never trust client-supplied owner IDs or roles.
7. Protect cookie-authenticated writes against CSRF; set secure cookie attributes and validate Origin.
8. Rate-limit OTP, login, public booking and report submissions. Do not enable paid SMS before explicit budget approval.
9. Use atomic D1 batches/transactions for booking and status changes. Never trust browser-side capacity counts.
10. Keep private API responses `Cache-Control: no-store`; do not cache private pages or user data in the service worker.
11. Keep identity/license documents private; do not place personal data or OTPs in logs.
12. Apply retention/deletion rules and keep audit logs append-only to ordinary application roles.

## Implementation sequence

1. **API skeleton and tests:** Khalija-only Worker module, route allowlist, JSON/body/method validation, no database dependency required for local tests.
2. **Session/auth foundation:** session hashing, cookies, CSRF, OTP challenge flow; SMS adapter stays disabled until approved.
3. **Public read APIs:** categories, service search and lodging search with strict field allowlists.
4. **Business APIs:** registration, profile, services, capacities, location, units and membership.
5. **Booking APIs:** service capacity, lodging overlap/holds, idempotency and cancellation.
6. **Admin and moderation APIs:** review queue, reports, audit and role administration.
7. **Frontend migration:** switch one Khalija page at a time from Supabase SDK calls to the new API; retain preview fallback and run regression tests.
8. **D1 readiness gate:** test migrations against SQLite, verify Cloudflare quota and budget, obtain explicit approval, then create/bind a dedicated D1 database only after authorization.
9. **Preview acceptance:** test on a dedicated non-production database and verify isolation/security before any production decision.

## Current known limitations

- Existing Khalija pages still call Supabase directly. The API is not implemented or connected yet.
- Existing PostgreSQL migrations cannot be executed on D1; the D1 schema and API are a separate implementation.
- No D1 database has been created and no SQL has been executed in Cloudflare.
- No production Worker configuration, binding, secret, domain, or route has been changed.
- The total spend ceiling remains 200,000 toman. Stop if forecast costs exceed it.
