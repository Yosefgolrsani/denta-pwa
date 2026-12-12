import pathlib
import sqlite3

ROOT = pathlib.Path(__file__).resolve().parents[3]
SCHEMA = ROOT / "cloudflare/d1/khalija/0001_initial_schema.sql"
schema = SCHEMA.read_text(encoding="utf-8")

def fresh_db():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(schema)
    db.execute("""
      INSERT INTO kh_users (id, phone, status, phone_verified_at)
      VALUES ('user-1', '+989120000000', 'active', '2026-12-12T00:00:00Z')
    """)
    db.commit()
    return db

def run_bootstrap(db, phone="+989120000000"):
    # Mirrors the two statements in the reviewed D1 db.batch template.
    # A D1 batch is atomic; BEGIN/ROLLBACK here models that boundary in SQLite tests.
    try:
        db.execute("BEGIN")
        db.execute("""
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
        """, ("2026-12-12T00:01:00Z", phone))
        db.execute("""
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
        """, (phone, "approved test bootstrap", "2026-12-12T00:01:00Z"))
        db.commit()
        return True
    except sqlite3.IntegrityError:
        db.rollback()
        return False

# Happy path: exactly one admin and one audit event.
db = fresh_db()
assert run_bootstrap(db)
assert db.execute("SELECT COUNT(*) FROM kh_admins").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM kh_admin_audit_logs WHERE action='initial_super_admin_bootstrap'").fetchone()[0] == 1

# Wrong/unregistered phone: the audit NOT NULL guard fails and rolls back all writes.
db = fresh_db()
assert not run_bootstrap(db, "+989199999999")
assert db.execute("SELECT COUNT(*) FROM kh_admins").fetchone()[0] == 0
assert db.execute("SELECT COUNT(*) FROM kh_admin_audit_logs").fetchone()[0] == 0

# Existing administrator: the one-time operation cannot add another admin or audit row.
db = fresh_db()
db.execute("INSERT INTO kh_admins (user_id, role) VALUES ('user-1', 'super_admin')")
db.commit()
assert not run_bootstrap(db)
assert db.execute("SELECT COUNT(*) FROM kh_admins").fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM kh_admin_audit_logs").fetchone()[0] == 0

# Existing bootstrap audit event: no new admin is created; the batch fails closed.
db = fresh_db()
db.execute("""
  INSERT INTO kh_admin_audit_logs (id, action, target_type)
  VALUES ('prior-event', 'initial_super_admin_bootstrap', 'admin')
""")
db.commit()
assert not run_bootstrap(db)
assert db.execute("SELECT COUNT(*) FROM kh_admins").fetchone()[0] == 0
assert db.execute("SELECT COUNT(*) FROM kh_admin_audit_logs").fetchone()[0] == 1

# Explicit schema invariant: SQLite must reject NULL in both bootstrap guard keys.
for table, column in (("kh_admins", "user_id"), ("kh_admin_audit_logs", "id")):
    try:
        if table == "kh_admins":
            db.execute("INSERT INTO kh_admins (user_id, role) VALUES (NULL, 'super_admin')")
        else:
            db.execute("INSERT INTO kh_admin_audit_logs (id, action, target_type) VALUES (NULL, 'x', 'admin')")
        raise AssertionError(f"{table}.{column} unexpectedly accepted NULL")
    except sqlite3.IntegrityError:
        pass

print("Super-admin bootstrap happy path, fail-closed rollback, one-time guard, and NOT NULL tests OK")
