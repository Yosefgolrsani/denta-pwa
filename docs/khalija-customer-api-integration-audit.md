# Khalija customer page ↔ isolated same-origin D1 API integration audit

Status: implementation in progress. This document does not authorize applying SQL, deploying a Worker, changing production, or merging PR #9.

## Current boundary
- Dedicated static assets: `public-khalija/` (created on the feature branch).
- Customer entry page: `public-khalija/index.html` and `public-khalija/khalija-customer.html`.
- Dedicated API router: `cloudflare/d1/khalija/api.js`.
- Dedicated Worker entrypoint: `cloudflare/khalija-worker.js`.
- Dedicated Worker config: `wrangler.khalija.jsonc`.
- D1 schema: `cloudflare/d1/khalija/0001_initial_schema.sql`.
- Dedicated D1 database: `khalija-db` (created; schema not applied).
- No live D1 runtime has been tested. CI/SQLite tests are simulations.

## Verified customer-page state
- The customer page imports only the browser-safe D1 API client and response adapters copied into `public-khalija/cloudflare/d1/khalija/`.
- The browser API client now requires the same HTTPS origin as the page and uses same-origin credentials. The separate API origin and CORS allowlist are no longer part of the hosting design.
- The customer page's service and lodging booking submit handler remains deliberately fail-closed. It does not send booking data to D1 or Supabase and does not display a success state.
- The customer page no longer contains legacy Supabase RPC calls. The earlier audit statement claiming those calls remained was stale and has been corrected here.
- The page must not fall back to the Denta Worker, shared Supabase project, or any Denta/Arianet credential.

## Static hosting implementation
- `wrangler.khalija.jsonc` points only to `./public-khalija`, binds `ASSETS`, and routes `/api/khalija/*` through the Worker first.
- The Worker delegates non-API requests only to `env.ASSETS`; it never reads the repository root or Denta assets.
- The Worker uses only the explicit `KHALIJA_DB` binding. Missing D1 fails closed.
- The customer page, manager login, registration, manager panel, bookings, admin, invite, mascot, icon, manifest, and service worker have been copied into the isolated static directory.
- The root app entry is the live customer search page, not the sample-data preview page. The preview remains clearly marked noindex/nofollow and must not be presented as live inventory.

## API route review
- Customer search routes are wired to the public handlers: categories, service search, and lodging search.
- Manager login, business registration, profile, service/availability/lodging-unit/member management, booking lists and status changes have corresponding route patterns and handler factories.
- Admin dashboard, collections, and item mutations have corresponding route patterns and admin handlers.
- SMS OTP remains deliberately unavailable: the Worker does not inject a delivery provider, so OTP requests fail closed with 503. Admin and manager login cannot be used until isolated OTP delivery is configured and tested.
- The router also contains reserved `auth_login` and `business_location_update` route patterns without active handler implementations. They return 501 and are not used by the current public pages; do not treat them as ready features.

## Booking and reporting blockers
- D1 service booking route: `POST /api/khalija/bookings/service`; fields: `availabilityId`, `customerName`, `customerPhone`, optional `customerNote`, optional `quantity`.
- D1 lodging booking route: `POST /api/khalija/bookings/lodging`; fields: `unitId`, `customerName`, `customerPhone`, `checkIn`, `checkOut`, `guests`, optional `unitsCount`, optional `customerNote`.
- Booking UI is not connected yet. Do not remove its fail-closed guard until D1 schema, API runtime, UI validation, and server-returned pending booking codes are tested.
- Lodging dates must be converted accurately to Gregorian `YYYY-MM-DD` before API submission.
- Reports still require an authenticated session and verify ownership through `customer_user_id`. Guest-created bookings have no customer user ID, so guest report ownership remains unresolved. Do not weaken authentication or CSRF.
- OTP delivery remains disabled until a separate Khalija provider and delivery contract are configured and tested.

## Explicitly not done
- No SQL/schema has been executed on Cloudflare D1.
- No isolated Worker has been deployed.
- No production route, Denta database, Denta Worker, or maintenance page has been changed.
- PR #9 remains unmerged.
