# Khalija D1 admin permission matrix

Status: policy specification for the isolated Khalija D1 API. This document does not create a database, execute SQL, connect a Worker, or change production.

## Roles

| Capability | support | moderator | super_admin |
|---|---:|---:|---:|
| Dashboard and paginated admin lists | Yes | Yes | Yes |
| View customer phone, private notes, identity/license documents | No | No by default | Only through a separately reviewed, purpose-limited detail endpoint |
| Review a submitted business (approve/reject) | No | Yes | Yes |
| Suspend or reinstate an approved business | No | Yes, with reason | Yes, with reason |
| Change booking status within the booking state machine | No | No | Yes |
| Review/resolve/reject reports | No | Yes | Yes |
| Assign a report to an admin | No | Yes | Yes |
| Add or change platform admin roles | No | No | Yes |
| Activate/deactivate platform admins | No | No | Yes |
| Read append-only audit history | Yes | Yes | Yes |
| Edit or delete audit history | Never | Never | Never |

## Mandatory controls for every write

1. Resolve the session from the HttpOnly session cookie and verify the active user and active kh_admins row on the server. Never trust a role, user ID, or permission sent by the browser.
2. Verify x-khalija-csrf against the session's stored CSRF-token hash. The router also requires an exact same-origin Origin header.
3. Require a non-empty Persian or English reason, trimmed and bounded to 10–500 characters. Reject missing, whitespace-only, or oversized reasons.
4. Validate the target, current state, requested state, and role permission server-side. Use conditional updates (... WHERE id = ? AND status = ?) to prevent stale writes.
5. Write the business mutation and its kh_admin_audit_logs row in the same D1 batch. If either operation fails, report failure; never report success before the batch completes.
6. Audit rows record actor user ID, action, target type/ID, reason, timestamp, and minimal before/after metadata. Do not store customer phone, private notes, credentials, session tokens, OTPs, or document contents in audit metadata.
7. Do not expose private customer data in central lists. A separately reviewed detail endpoint must have a documented purpose, role gate, minimal field selection, and audit event.
8. Return 401 for no valid session, 403 for insufficient role or CSRF failure, 404 for missing targets, 400 for invalid input, and 409 for stale/invalid state transitions. Avoid leaking whether a private record exists to unauthorized callers.

## State rules

- Business review: only pending may become approved or rejected. A moderator or super admin may suspend an approved business and reinstate a suspended business to approved. Re-review of terminal rejected records requires a separately specified appeal flow; do not silently reopen them.
- Service and lodging bookings use the existing state machine: pending -> confirmed|cancelled|rejected; confirmed -> cancelled|completed. No direct completion from pending and no reopening closed states. Lodging confirmation must also respect the existing hold-expiry and inventory constraints.
- Reports: open -> under_review|rejected; under_review -> resolved|rejected|open. A resolution/rejection requires a reason. Reopening a resolved report is reserved to super_admin pending a documented appeal process.
- Admin membership: only super_admin may change another admin's role or active flag. Prevent self-demotion/deactivation and ensure the last active super_admin cannot be deactivated or demoted.

## Implementation gates

- Add mutation handlers only after tests cover each role, missing/invalid CSRF, missing reason, stale state, batch/audit failure, privacy boundaries, and last-super-admin protection.
- Keep the API isolated from worker.js and any real D1 binding until explicit owner approval, quota review, backup/rollback plan, and security review.
- Do not apply this SQLite schema to Supabase/PostgreSQL.
- Production remains in maintenance mode; PR #9 remains unmerged and no production deployment is authorized by this document.
