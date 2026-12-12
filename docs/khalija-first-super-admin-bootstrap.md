# Khalija first super-admin bootstrap — controlled runbook

Status: DESIGN ONLY. Do not execute until a dedicated Khalija D1 database exists, its binding is verified, and the owner explicitly approves the bootstrap operation.

## Security goals

- No public HTTP bootstrap endpoint.
- No hard-coded phone number, user ID, password, or secret in source control.
- No automatic promotion on registration or OTP login.
- Only an already-existing, active Khalija account with a verified phone may be promoted.
- Bootstrap is one-time: it succeeds only while the Khalija admin table is empty.
- The operation is performed manually by an authorized operator in the dedicated Khalija D1 console, never in the shared Denta Supabase project or Denta Worker.
- Record an audit event and verify the resulting role before enabling admin operations.

## Preconditions

1. Confirm the selected Cloudflare D1 database is dedicated to Khalija; verify its database name and ID in the Cloudflare dashboard.
2. Confirm the isolated Worker is configured to bind only that D1 as `KHALIJA_DB`.
3. Apply and review the Khalija SQLite migrations against that D1 only, after separate explicit approval.
4. Create the intended first administrator's Khalija account through the normal registration/login flow.
5. Verify the intended account has `status = 'active'` and a non-null `phone_verified_at`. Confirm identity out-of-band with the project owner. Do not rely only on a phone string supplied in a chat.
6. Confirm `kh_admins` contains zero rows. If any row exists, stop; use the normal audited admin-management flow instead.
7. Take note of the operator, date, D1 database ID, and approval record in the project change log. Never paste credentials or OTPs into the log.

## One-time SQL template (D1 / SQLite only)

Replace the two clearly marked placeholders in the Cloudflare D1 console with values independently verified by the operator. Do not commit the substituted values to Git.

```sql
BEGIN IMMEDIATE;

INSERT INTO kh_admins (user_id, role, is_active, created_at)
SELECT u.id, 'super_admin', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM kh_users AS u
WHERE u.phone = '<VERIFIED_KHALIJA_ACCOUNT_PHONE>'
  AND u.status = 'active'
  AND u.phone_verified_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM kh_admins);

-- The operator must verify that exactly one row was inserted.
SELECT changes() AS inserted_admin_rows;

-- Only if inserted_admin_rows is exactly 1, record the bootstrap event:
INSERT INTO kh_admin_audit_logs
  (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at)
SELECT
  lower(hex(randomblob(16))),
  a.user_id,
  'initial_super_admin_bootstrap',
  'admin',
  a.user_id,
  '<APPROVAL_REFERENCE_AND_OPERATOR_REASON>',
  '{"method":"manual_d1_console","one_time":true}',
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM kh_admins AS a
WHERE a.role = 'super_admin'
  AND a.is_active = 1
  AND a.user_id = (
    SELECT id FROM kh_users
    WHERE phone = '<VERIFIED_KHALIJA_ACCOUNT_PHONE>'
      AND status = 'active'
      AND phone_verified_at IS NOT NULL
  )
  AND (SELECT COUNT(*) FROM kh_admins) = 1;

COMMIT;
```

Important: Execute the insertion and audit as a controlled single transaction using a D1-compatible transaction workflow. If the console does not support explicit transactions, do not paste this block; use a reviewed D1 batch with the same conditional guards and verify each statement's affected-row count. Do not rerun blindly after an uncertain result.

## Post-checks

Run read-only checks in the same dedicated D1:

```sql
SELECT a.user_id, u.phone, u.display_name, a.role, a.is_active, a.created_at
FROM kh_admins a JOIN kh_users u ON u.id = a.user_id
WHERE a.role = 'super_admin';

SELECT action, target_type, target_id, reason, created_at
FROM kh_admin_audit_logs
WHERE action = 'initial_super_admin_bootstrap'
ORDER BY created_at DESC;
```

Confirm exactly one active super-admin and exactly one matching audit record. Test login through the isolated Khalija Worker only after its D1 binding and auth configuration are ready.

## Stop conditions

Stop without changes if the D1 identity/binding is uncertain, the intended account is not verified and active, any admin row already exists, the transaction semantics are unclear, or owner approval has not been explicitly given.

This runbook is not a migration and has not been executed. It does not create a database, bind a Worker, send SMS, change Denta, merge PR #9, or deploy production.
