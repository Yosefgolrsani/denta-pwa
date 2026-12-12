# Khalija customer page ↔ isolated D1 API integration audit

Status: preparation only. This document does not authorize applying SQL, deploying a Worker, changing production, or merging PR #9.

## Current boundary
- Customer page: `khalija-customer.html`
- Dedicated API router: `cloudflare/d1/khalija/api.js`
- Handler composition: `cloudflare/d1/khalija/auth-api.js`
- Dedicated Worker entrypoint: `cloudflare/khalija-worker.js`
- D1 schema: `cloudflare/d1/khalija/0001_initial_schema.sql`
- D1 database: `khalija-db` (created, schema not applied)
- No live D1 runtime has been tested. CI/SQLite tests are simulations.

## Confirmed page dependencies that must be removed before D1 cutover
The customer page currently:
- Loads `/api/khalija-config`, creates a Supabase client, and reads categories from `khalija_categories`.
- Reads availability with a Supabase join over `khalija_availability`, `khalija_businesses`, and `khalija_services`.
- Creates service and lodging bookings through Supabase RPCs.
- Searches lodging and creates booking reports through Supabase RPCs.
- Loads the Supabase JS CDN library.

Do not simply replace the URL: the current UI data contract differs from the D1 API contract.

## Response-shape mapping required

### Categories
D1: `{ items: [{ id, parent_id, slug, title_fa, kind }] }`
UI currently expects category fields `name_fa` and `slug`.
Adapter should map `title_fa → name_fa`.

### Service search
D1: `{ items: [{ availability_id, business_id, business_title, province, city, address, latitude, longitude, category, category_title, service_id, service_title, duration_minutes, price_toman, starts_at, ends_at, capacity_remaining }] }`
UI currently expects:
- top-level `id`, `starts_at`, `ends_at`, `capacity_remaining`
- `business: { id, name, province, city, location_lat, location_lng, category: { slug, name_fa } }`
- `service: { id, title, duration_minutes, price_amount }`
Adapter must construct this nested shape, mapping `availability_id → id`, `business_title → business.name`, `latitude/longitude → location_lat/location_lng`, `category_title → category.name_fa`, `service_title → service.title`, and `price_toman → service.price_amount`.
The current D1 query does not return a public note field; do not fabricate one.

### Lodging search
D1: `{ items: [{ unit_id, business_id, business_title, unit_title, unit_type, capacity_guests, price_per_night_toman, province, city, address, latitude, longitude, units_remaining }] }`
UI currently expects `business_name`, `nightly_rate`, `location_lat`, `location_lng`, and `inventory_remaining`.
Adapter should map these fields. D1 query must also return a safe business description if the UI continues displaying it; otherwise remove that UI field. The current UI asks for a city and date range; the D1 API also supports province and guest count.

## Booking and reporting blockers
- Service booking route is `POST /api/khalija/bookings/service`; payload fields: `availabilityId`, `customerName`, `customerPhone`, optional `customerNote`, optional `quantity`.
- Lodging booking route is `POST /api/khalija/bookings/lodging`; payload fields: `unitId`, `customerName`, `customerPhone`, `checkIn`, `checkOut`, `guests`, optional `unitsCount`, optional `customerNote`.
- Current lodging date inputs submit `YYYY-MM-DD`, but booking handler's `validDate` currently accepts only ISO timestamps with a time and timezone. Align the contract safely before enabling lodging booking.
- Booking handlers allow guest bookings (no session required), with hashed IP/phone rate limiting and capacity triggers. The UI must show a pending request, not a confirmed reservation.
- Reports handler currently requires an authenticated session and verifies booking ownership by `customer_user_id`. Guest-created bookings have a null `customer_user_id`, so the current anonymous customer report UI cannot use this endpoint.
- UI report reason values such as `service_issue`, `price_issue`, `stay_issue`, and `no_show` do not match D1 report categories (`complaint`, `fraud`, `safety`, `license`, `content`, `other`). Design a secure guest-report verification mechanism or require sign-in and update the UI; do not weaken ownership checks.
- The page must not show a success message until the D1 API returns a successful response.

## Safe implementation sequence
1. Add tested response adapters for categories, service search, and lodging search.
2. Add a single explicit API base configuration for the dedicated Worker; do not use relative paths that could hit the Denta Worker accidentally.
3. Replace Supabase reads only after adapters and tests pass; remove the Supabase CDN dependency only when no remaining code uses it.
4. Align guest booking date/payload handling and verify the capacity/hold behavior.
5. Decide and implement a secure reporting flow for guest bookings; keep rate limiting and ownership verification.
6. Test API route wiring, response contracts, empty/error states, and map coordinates using local mocks.
7. Only after code review, separately request approval before applying schema to the dedicated D1 or deploying the isolated Worker.

## Explicitly not done
- No SQL/schema has been executed on Cloudflare D1.
- No isolated Worker has been deployed.
- No production route, Denta database, Denta Worker, or maintenance page has been changed.
- PR #9 remains unmerged.
