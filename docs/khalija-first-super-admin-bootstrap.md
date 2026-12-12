# Khalija first super-admin bootstrap — controlled runbook

Status: DESIGN ONLY. Do not execute until a dedicated Khalija D1 database exists, its binding is verified, and the owner explicitly approves the bootstrap operation.

## Security goals

- No public HTTP bootstrap endpoint.
- No hard-coded phone number, user ID, password, or secret in source control.
- No automatic promotion on registration or OTP login.
- Only an already-existing, active Khalija account with a verified phone may be promoted.
- Bootstrap is one-time: it succeeds only while the Khalija admin table is empty.
- The operation is performed by an authorized operator using a reviewed, one-shot D1 batch against the dedicated Khalija D1 only, never the shared Denta Supabase project or Denta Worker.
- The admin row and audit event are committed atomically.

## Preconditions

1. Confirm the selected Cloudflare D1 database is dedicated to Khalija; verify its database name and ID in the Cloudflare dashboard.
2. Confirm the isolated Worker is configured to bind only that D1 as `KHALIJA_DB`.
3. Apply and review the Khalija SQLite migrations against that D1 only, after separate explicit approval.
4. Create the intended first administrator's Khalija account through the normal registration/login flow.
5. Verify the intended account has `status = 'active'` and a non-null `phone_verified_at`. Confirm identity out-of-band with the project owner. Do not rely only on a phone string supplied in a chat.
6. Confirm `kh_admins` contains zero rows. If any row exists, stop; use the normal audited admin-management flow instead.
7. Record the operator, date, D1 database ID, and approval reference in the project change log. Never paste credentials or OTPs into the log.

## D1 transaction requirement

Cloudflare D1 rejects SQL transaction-control statements such as `BEGIN`, `COMMIT`, and `SAVEPOINT`. The supported atomic multi-statement operation is the D1 binding's `db.batch([...])`; D1 executes the statements in order in one SQLite transaction and rolls the entire batch back if a statement fails. Do not paste a `BEGIN/COMMIT` block into the D1 console or execute the two writes separately. See the official [D1 SQL statements documentation](https://developers.cloudflare.com/d1/sql-api/sql-statements/) and [D1 database binding documentation](https://developers.cloudflare.com/d1/worker-api/d1-database/).

## Reviewed one-time batch template (JavaScript / D1 binding)

This is a template for a controlled one-shot operator script, not a public API route. The operator must supply the verified phone and approval reason at execution time through a secure local prompt or protected operator environment; never commit them to Git or put them in source code. The script must use the dedicated D1 binding and must not import or call the Denta Worker, Supabase, or SMS integrations.

```js
// Run only after all preconditions and explicit owner approval.
// db MUST be the verified dedicated Khalija D1 binding (KHALIJA_DB).
// verifiedPhone and approvalReason are supplied securely at runtime.
if (!db || typeof db.batch !== "function") {
  throw new Error("Dedicated Khalija D1 binding is required");
}
if (!/\+989\d{9}$/.test(verifiedPhone)) {
  throw new Error("Verified Iranian mobile number is required");
}
if (typeof approvalReason !== "string" ||
    approvalReason.trim().length < 10 ||
    approvalReason.trim().length > 500) {
  throw new Error("Approval reference and reason are required");
}

// Preflight: operator must independently verify this reports zero.
const preflight = await db.prepare(
  "SELECT COUNT(*) AS total FROM kh_admins"
).first();
if (Number(preflight?.total ?? -1) !== 0) {
  throw new Error("Bootstrap stopped: kh_admins is not empty");
}

const now = new Date().toISOString();
const adminInsert = db.prepare(`
  INSERT INTO kh_admins (user_id, role, is_active, created_at)
  SELECT u.id, 'super_admin', 1, ?
  FROM kh_users AS u
  WHERE u.phone = ?
    AND u.status = 'active'
    AND u.phone_verified_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM kh_admins)
    AND NOT EXISTS (
      SELECT 1 FROM kh_admin_audit_logs
      WHERE action = 'initial_super_admin_bootstrap'
    )
`).bind(now, verifiedPhone);

const auditInsert = db.prepare(`
  INSERT INTO kh_admin_audit_logs
    (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at)
  SELECT
    CASE WHEN changes() = 1
      AND (SELECT COUNT(*) FROM kh_admins) = 1
      AND EXISTS (
        SELECT 1 FROM kh_admins a
        JOIN kh_users u ON u.id = a.user_id
        WHERE a.role = 'super_admin'
          AND a.is_active = 1
          AND u.phone = ?
          AND u.status = 'active'
          AND u.phone_verified_at IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM kh_admin_audit_logs
        WHERE action = 'initial_super_admin_bootstrap'
      )
    THEN lower(hex(randomblob(16)))
    ELSE NULL END,
    (SELECT user_id FROM kh_admins WHERE role = 'super_admin' AND is_active = 1 LIMIT 1),
    'initial_super_admin_bootstrap', 'admin',
    (SELECT user_id FROM kh_admins WHERE role = 'super_admin' AND is_active = 1 LIMIT 1),
    ?, '{"method":"one_time_d1_batch","one_time":true}', ?
`).bind(verifiedPhone, approvalReason.trim(), now);

// D1 batch is the atomic boundary: both writes commit, or neither does.
const results = await db.batch([adminInsert, auditInsert]);
const insertedAdmin = Number(results?.[0]?.meta?.changes ?? 0);
const insertedAudit = Number(results?.[1]?.meta?.changes ?? 0);
if (insertedAdmin !== 1 || insertedAudit !== 1) {
  // Do not retry blindly. Inspect the database read-only first.
  throw new Error(
    `Bootstrap did not complete as expected (admin=${insertedAdmin}, audit=${insertedAudit}). Stop and investigate.`
  );
}
```

Important: the preflight SELECT is a safety check for the operator, not the concurrency control. SQLite permits NULL in some TEXT PRIMARY KEY columns unless NOT NULL is stated explicitly, so the Khalija schema now declares both `kh_admins.user_id` and `kh_admin_audit_logs.id` as `PRIMARY KEY NOT NULL`. The audit INSERT deliberately uses a NULL audit ID only when the immediately preceding admin INSERT did not change exactly one row or another guard fails. The explicit NOT NULL constraint then causes a constraint error; D1 rolls back the entire batch, including the admin INSERT. The post-batch affected-row checks are an additional verification, not the rollback mechanism. Do not retry after any error until read-only inspection establishes the exact database state.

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

Stop without changes if the D1 identity/binding is uncertain, the intended account is not verified and active, any admin row already exists, batch result counts are not exactly one each, or owner approval has not been explicitly given.

This runbook is not a migration and has not been executed. It does not create a database, bind a Worker, send SMS, change Denta, merge PR #9, or deploy production.
