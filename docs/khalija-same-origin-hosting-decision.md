# Khalija same-origin customer + API architecture decision

Status: design decision only. No deployment, D1 migration, SQL execution, production change, or PR merge is authorized by this document.

## Decision

Prefer one dedicated Khalija Worker serving both:
- Khalija-only static assets from a dedicated `public-khalija/` directory.
- The existing `/api/khalija/*` API routes, backed only by the dedicated `KHALIJA_DB` binding.

This is simpler than a cross-origin browser-to-API design or an extra service-binding hop. The browser will call relative `/api/khalija/*` URLs on the exact same HTTPS origin as the page. The API's exact same-origin `Origin` check can remain in place for write requests. Do not add wildcard CORS, cross-origin POST, or credentials shared across origins.

Cloudflare Workers Static Assets supports a dedicated `assets.directory`, an optional `ASSETS` binding, and selective `run_worker_first` routing. Configure API paths to run through the Worker first; static paths can be served as assets. See the current Cloudflare documentation:
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/workers/static-assets/

## Required isolation

1. Add only Khalija public files to `public-khalija/`. Do not point the assets directory at the repository root or the existing Denta public directory.
2. Include only required Khalija HTML pages, Khalija SVG icons/mascot, manifest, service worker, and the two browser-safe customer modules (API client and adapters) at the paths expected by the HTML.
3. Do not publish server-side handlers, SQL migrations, Wrangler configs, tests, secrets, Denta HTML/assets, or internal project files as static assets.
4. Keep the existing Denta `worker.js`, `wrangler.jsonc`, production Worker, Denta Supabase project, and Denta domain deployment untouched.
5. Keep the dedicated Khalija Worker config and `KHALIJA_DB` binding. The dedicated Worker must never fall back to Denta/Supabase.

## API and browser changes required

- Replace the customer module's separate-origin-only resolver with a same-origin relative API client. Reject non-HTTPS production pages, unexpected origins, credentials, query/hash in configured origins, and any API path outside the explicit Khalija allowlist.
- Use `fetch('/api/khalija/...')` with `credentials: 'same-origin'`, `cache: 'no-store'`, and `redirect: 'error'` for authenticated manager flows. Public GET may omit credentials where appropriate.
- Preserve the API router's exact same-origin `Origin` check for all write methods.
- Keep CSRF token checks for authenticated state-changing operations. Same-origin alone is not a substitute for CSRF.
- Keep the current customer booking form fail-closed until D1 schema is applied in the dedicated database, runtime API is verified, and the service/lodging booking UI is connected to the correct endpoints.
- Convert lodging date values correctly to Gregorian `YYYY-MM-DD` before sending to the API; do not silently send Jalali values as Gregorian.
- Guest booking reports remain blocked until a safe ownership-verification design exists. Do not weaken the authenticated ownership check.
- Do not activate OTP until an independent Khalija SMS provider and delivery contract are configured and tested. No Denta/Arianet credentials may be reused.

## Static asset and route validation

Before any deployment, add tests/checks proving:
- Only the dedicated `public-khalija/` directory is uploaded.
- Denta files, server modules, SQL, tests, configs, and secrets are absent from the asset manifest.
- `/api/khalija/*` reaches the Worker handler and never falls through to a static file.
- Static Khalija pages and their referenced icons/modules/manifest/service worker resolve on the same origin.
- Unrelated paths return 404 and are not served from Denta.
- Cross-origin writes remain rejected; same-origin writes still require authentication and CSRF as applicable.
- No customer page code references Supabase RPC/CDN, the Denta Worker, or Denta/Arianet credentials.

## Important current-code findings

- `cloudflare/khalija-worker.js` currently returns 404 for every non-`/api/khalija/*` request and does not serve static assets.
- `cloudflare/d1/khalija/customer-api.js` currently requires a separate HTTPS origin and explicitly rejects same-origin; it must be changed before same-origin hosting can work.
- `wrangler.khalija.jsonc` currently has no `assets.directory` configuration.
- `khalija-customer.html` still has a deliberately blank `configuredOrigin` and blocks booking submissions. Preserve this fail-closed behavior until integration tests pass.
- Manager/login pages already call relative `/api/khalija/*` routes with same-origin credentials, so same-origin hosting matches their existing request pattern.
- The customer HTML dynamically imports `./cloudflare/d1/khalija/customer-api.js` and `customer-adapters.js`; if those paths are retained, only those two browser-safe modules should be copied into the dedicated public asset tree. Never expose the server-side directory wholesale.

## Known product/security blockers before launch

- Dedicated D1 schema has not been applied and no live D1 runtime test has occurred.
- Booking submission UI remains disabled; no real booking can be accepted yet.
- Guest report ownership flow is unresolved.
- OTP delivery is not configured.
- The D1 database is in an Eastern North America region; assess applicable Iranian privacy/data-residency obligations before storing real customer personal data there.
- Existing demo/sample listings must not be presented as verified real businesses.
- Do not merge PR #9 or deploy either Worker as part of this design-only step.

## Next implementation sequence

1. Inventory all Khalija pages and exact referenced static assets; create the minimal isolated `public-khalija/` tree.
2. Add same-origin browser API client tests and static/API routing tests.
3. Add a dedicated Khalija site/API Wrangler config using only `public-khalija/` plus the existing D1 binding.
4. Update the isolated Worker to route API requests and serve only its asset binding for non-API paths.
5. Run repository tests and inspect the uploaded asset manifest.
6. Review the customer page for all legacy Supabase references and remove them only after identifying every remaining use.
7. Keep schema application, Worker deployment, merge, and production launch as separately approved actions.
