# Khalija customer page ↔ isolated D1 API integration audit

Status: preparation only. This document does not authorize applying SQL, deploying a Worker, changing production, or merging PR #9.

## Current boundary
- Customer page: `khalija-customer.html`
- Dedicated API router: `cloudflare/d1/khalija/api.js`
- Dedicated Worker entrypoint: `cloudflare/khalija-worker.js`
- D1 schema: `cloudflare/d1/khalija/0001_initial_schema.sql`
- Dedicated D1 database: `khalija-db` (created; schema not applied)
- No live D1 runtime has been tested. CI/SQLite tests are simulations.

## Verified customer-page state
- The customer page imports the D1 API client and response adapters.
- `configuredOrigin` is deliberately empty. Initialization fails closed until the dedicated Worker is deployed and its exact origin is configured.
- The customer page still contains legacy Supabase RPC calls for service booking, lodging booking, and customer reports. These paths must be removed before D1 cutover; do not activate the page by merely filling in the API origin.
- The page must not fall back to the Denta Worker, shared Supabase project, or any Denta/Arianet credential.

## Existing tested response adapters
The following adapter functions and tests already exist in `customer-adapters.js`:
- Categories: D1 `title_fa` maps to the UI's `name_fa`.
- Service search: flat D1 rows map to the nested business/service view model, including real coordinates and Toman prices.
- Lodging search: D1 inventory, nightly price, address, and coordinates map to the UI model. No business description is fabricated.
- Malformed rows are discarded.

The D1 service search response includes `availability_id`, business/service identifiers and titles, province/city/address, coordinates, category, price, times, and remaining capacity.

The D1 lodging search response includes unit/business identifiers and titles, unit type, guest capacity, nightly price, location, and `units_remaining`.

## Booking and reporting blockers
- D1 service booking route: `POST /api/khalija/bookings/service`; fields: `availabilityId`, `customerName`, `customerPhone`, optional `customerNote`, optional `quantity`.
- D1 lodging booking route: `POST /api/khalija/bookings/lodging`; fields: `unitId`, `customerName`, `customerPhone`, `checkIn`, `checkOut`, `guests`, optional `unitsCount`, optional `customerNote`.
- Lodging date parsing has been updated: `normalizeLodgingDate` accepts valid Gregorian `YYYY-MM-DD` calendar dates, rejects invalid dates, and preserves date-only semantics. The earlier audit note claiming that the handler only accepted timestamps is obsolete.
- Lodging booking uses Tehran's calendar date for the minimum check-in date and creates a 15-minute pending hold. The database trigger checks overlapping confirmed stays and still-active pending holds against unit inventory.
- Service and lodging public bookings are guest-capable, rate-limited using one-way IP/phone hashes, and must be displayed as pending requests until the business confirms them.
- Reports still require an authenticated session and verify ownership through `customer_user_id`. Guest-created bookings have no customer user ID, so the current anonymous report UI cannot call this endpoint safely.
- The legacy UI report reasons do not match D1 report categories. Implement a deliberate, verified guest-report flow or require sign-in; do not weaken ownership or CSRF checks.
- Legacy Supabase booking/report calls must be removed and replaced with the D1 routes before showing any success state.

## Safe implementation sequence
1. Keep the existing tested response adapters and add end-to-end contract tests for the customer page.
2. Keep the API origin unset until the isolated Worker is deployed and the exact customer origin/CORS policy is verified.
3. Remove all legacy Supabase reads, RPC calls, and CDN dependencies from the customer page; use only the explicit dedicated D1 API client.
4. Implement service and lodging booking submissions against D1, with pending-state messaging and server-returned booking codes.
5. Decide and implement secure customer report verification without weakening ownership, authentication, or CSRF.
6. Verify lodging search overlap and remaining inventory, service map coordinates, empty/error states, and route behavior with local mocks.
7. Only after code review, separately request approval before applying schema to the dedicated D1 or deploying the isolated Worker.

## Explicitly not done
- No SQL/schema has been executed on Cloudflare D1.
- No isolated Worker has been deployed.
- No production route, Denta database, Denta Worker, or maintenance page has been changed.
- PR #9 remains unmerged.
