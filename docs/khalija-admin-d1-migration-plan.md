# Khalija platform-admin migration plan (D1)

Status: planning only. This document does not create a D1 database, execute SQL, connect a Worker, or change production.

## Verified current state

- `khalija-admin.html` is a browser-side Supabase client. It loads `/api/khalija-config`, calls `supabase.auth.getUser()`, checks `khalija_is_admin`, and invokes Supabase RPCs for business review, business status, booking lists/status, availability, members, reports, and audit history.
- The isolated D1 router in `cloudflare/d1/khalija/api.js` declares admin route patterns for dashboard, businesses, bookings, availability, members, reports, audit logs, and selected updates.
- Those route patterns are not proof of implementation: `auth-api.js` currently composes auth, business, and booking handlers only. No D1 admin handler module is composed.
- The D1 schema already defines `kh_admins` with roles `super_admin`, `moderator`, `support`, plus `kh_admin_audit_logs`.
- D1 report statuses are `open`, `under_review`, `resolved`, `rejected`; the existing admin page uses legacy labels such as pending/reviewed/dismissed/action_taken. The UI/API must use a deliberate mapping, not write legacy values into D1.
- The current manager/customer D1 API is isolated and is not imported by `worker.js`. The existing Denta/Supabase configuration must remain untouched.

## Required implementation sequence

1. **Admin identity and authorization**
   - Resolve the session on the server from the Khalija-only session cookie.
   - Look up the active user in `kh_admins` for every admin request.
   - Deny by default if the user is absent, inactive, or lacks the required role.
   - Never accept admin status, user ID, role, or business scope from browser-supplied fields.
   - Define explicit permissions for `super_admin`, `moderator`, and `support`; support must not inherit review, suspension, or role-management rights.

2. **Read-only dashboard and lists**
   - Implement paginated, bounded D1 queries for summary, businesses, service bookings, lodging bookings, availability, memberships, reports, and audit logs.
   - Return only fields required by the admin UI. Minimize customer personal data and never expose OTP/session secrets.
   - Apply stable ordering and validated limits/offsets; do not fetch every row in an unbounded loop.

3. **Privileged mutations**
   - Business approval/rejection/suspension and reactivation.
   - Booking oversight only where policy explicitly permits it.
   - Capacity cancellation only with a reason and clear inventory effects.
   - Member role changes/removal with owner-protection rules.
   - Report state transitions using the D1 status vocabulary.
   - Require same-origin + CSRF checks, server-side role checks, input validation, and a non-empty reason for sensitive actions.

4. **Audit trail**
   - Write an audit row in the same D1 batch/transaction as each privileged mutation.
   - Record actor, action, target type/id, reason, timestamp, and minimal metadata.
   - Do not allow the browser to create, edit, or delete audit rows.
   - Treat audit history as append-only at the application layer.

5. **Tests before UI migration**
   - Unauthenticated and non-admin requests are denied.
   - Inactive admin accounts are denied.
   - Support cannot perform moderator/super-admin actions.
   - Moderator cannot change admin roles or grant super-admin.
   - Super-admin actions require CSRF and reason.
   - Cross-business IDs cannot bypass authorization.
   - Every successful mutation produces exactly one audit record; failed mutations produce none.
   - Pagination, status filters, privacy redaction, and report status mapping are covered.
   - Run the existing Khalija validation workflows.

6. **UI migration**
   - Replace the Supabase client and all `sb.rpc(...)` calls in `khalija-admin.html` with same-origin `/api/khalija/admin/*` requests.
   - Keep the page unavailable until the D1 admin API is fully implemented and tested.
   - Do not reuse Denta auth, Supabase keys, tables, or admin RPCs.

## Safety boundary

Do not merge PR #9, edit `worker.js`, create/bind D1, run any SQL, or deploy until the user explicitly authorizes the relevant release step and the independent Khalija database and security checks are ready.
