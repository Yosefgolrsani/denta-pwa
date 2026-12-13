-- KHALIJA ONLY: Cloudflare D1 / SQLite schema.
-- This file is a design artifact only. It has NOT been executed against any database.
-- Do not apply to Supabase/PostgreSQL. Apply only to a dedicated Khalija D1 database
-- after explicit owner approval, quota review, backup/rollback plan, and security review.
-- D1 enforces foreign keys automatically; changing PRAGMA foreign_keys inside
-- D1's implicit migration transaction is not supported or required.

CREATE TABLE IF NOT EXISTS kh_users (
  id TEXT PRIMARY KEY NOT NULL,
  phone TEXT,
  email TEXT,
  password_hash TEXT,
  display_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','deleted')),
  phone_verified_at TEXT,
  email_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (phone IS NULL OR length(phone) BETWEEN 10 AND 16),
  CHECK (email IS NULL OR length(email) <= 254)
);
CREATE UNIQUE INDEX IF NOT EXISTS kh_users_phone_uq ON kh_users(phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS kh_users_email_uq ON kh_users(lower(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS kh_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES kh_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS kh_sessions_user_expiry_idx ON kh_sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS kh_otp_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login','register','verify_phone','reset_password')),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  request_ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS kh_otp_phone_created_idx ON kh_otp_challenges(phone, created_at);
CREATE INDEX IF NOT EXISTS kh_otp_ip_created_idx ON kh_otp_challenges(request_ip_hash, created_at);

CREATE TABLE IF NOT EXISTS kh_categories (
  id TEXT PRIMARY KEY NOT NULL,
  parent_id TEXT REFERENCES kh_categories(id),
  slug TEXT NOT NULL UNIQUE,
  title_fa TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('service','lodging','auto_service','other')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0
);

INSERT INTO kh_categories (id, slug, title_fa, kind, sort_order) VALUES
  ('cat-beauty', 'beauty', 'زیبایی و آرایشگاه', 'service', 10),
  ('cat-fitness', 'fitness', 'ورزش و باشگاه', 'service', 20),
  ('cat-health-clinics', 'health-clinics', 'دندان‌پزشکی و کلینیک', 'service', 30),
  ('cat-education', 'education', 'آموزش و کلاس', 'service', 40),
  ('cat-photography', 'photography', 'عکاسی و تولید محتوا', 'service', 50),
  ('cat-travel', 'travel', 'اقامت و گردشگری', 'lodging', 60),
  ('cat-events', 'events', 'تالار و رویداد', 'other', 70),
  ('cat-auto-services', 'auto-services', 'خدمات خودرو', 'auto_service', 80),
  ('cat-other', 'other', 'سایر خدمات', 'other', 90)
ON CONFLICT(slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS kh_businesses (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES kh_users(id),
  category_id TEXT REFERENCES kh_categories(id),
  title TEXT NOT NULL,
  slug TEXT UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  phone_public TEXT,
  province TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  latitude REAL,
  longitude REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('draft','pending','approved','rejected','suspended')),
  verification_status TEXT NOT NULL DEFAULT 'not_submitted' CHECK (verification_status IN ('not_submitted','pending','verified','rejected','expired')),
  license_type TEXT,
  license_number TEXT,
  license_document_key TEXT,
  reviewed_by TEXT REFERENCES kh_users(id),
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((latitude IS NULL AND longitude IS NULL) OR
         (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
);
CREATE INDEX IF NOT EXISTS kh_businesses_owner_idx ON kh_businesses(owner_user_id);
CREATE INDEX IF NOT EXISTS kh_businesses_public_search_idx ON kh_businesses(status, province, city, category_id);
CREATE INDEX IF NOT EXISTS kh_businesses_geo_idx ON kh_businesses(latitude, longitude);

-- Owner plan entitlements are managed by Khalija administrators only.
-- Missing/expired entitlements fall back to the free plan (one business).
-- business_limit = 0 means unlimited businesses while VIP is active.
CREATE TABLE IF NOT EXISTS kh_owner_entitlements (
  owner_user_id TEXT PRIMARY KEY NOT NULL REFERENCES kh_users(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('free','vip')),
  business_limit INTEGER NOT NULL CHECK (business_limit >= 0),
  starts_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT,
  granted_by TEXT REFERENCES kh_users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((plan_code = 'free' AND business_limit = 1) OR
         (plan_code = 'vip' AND (business_limit = 0 OR business_limit >= 2)))
);

CREATE TRIGGER IF NOT EXISTS kh_business_owner_plan_limit
BEFORE INSERT ON kh_businesses
WHEN (
  SELECT COUNT(*) FROM kh_businesses
  WHERE owner_user_id = NEW.owner_user_id
) >= COALESCE((
  SELECT CASE
    WHEN plan_code = 'vip'
      AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
    THEN business_limit
    ELSE 1
  END
  FROM kh_owner_entitlements
  WHERE owner_user_id = NEW.owner_user_id
), 1)
AND COALESCE((
  SELECT CASE
    WHEN plan_code = 'vip'
      AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
    THEN business_limit
    ELSE 1
  END
  FROM kh_owner_entitlements
  WHERE owner_user_id = NEW.owner_user_id
), 1) > 0
BEGIN
  SELECT RAISE(ABORT, 'BUSINESS_LIMIT_REACHED');
END;

CREATE TABLE IF NOT EXISTS kh_business_members (
  business_id TEXT NOT NULL REFERENCES kh_businesses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES kh_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('manager','staff')),
  permissions_json TEXT NOT NULL DEFAULT '{}',
  invited_by TEXT REFERENCES kh_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (business_id, user_id)
);
CREATE INDEX IF NOT EXISTS kh_business_members_user_idx ON kh_business_members(user_id);


-- Pending team invitations. Only a SHA-256 token hash is persisted; raw tokens are shown once.
CREATE TABLE IF NOT EXISTS kh_business_invites (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT NOT NULL REFERENCES kh_businesses(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','staff')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL REFERENCES kh_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES kh_users(id),
  revoked_at TEXT,
  CHECK ((accepted_at IS NULL AND accepted_by IS NULL) OR (accepted_at IS NOT NULL AND accepted_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS kh_business_invites_business_idx ON kh_business_invites(business_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS kh_business_invites_pending_phone_uq ON kh_business_invites(business_id, phone)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS kh_services (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT NOT NULL REFERENCES kh_businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  price_toman INTEGER CHECK (price_toman IS NULL OR price_toman >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS kh_services_business_active_idx ON kh_services(business_id, is_active);

CREATE TABLE IF NOT EXISTS kh_availability (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT NOT NULL REFERENCES kh_businesses(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES kh_services(id) ON DELETE CASCADE,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 1000),
  reserved_count INTEGER NOT NULL DEFAULT 0 CHECK (reserved_count >= 0 AND reserved_count <= capacity),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
  created_by TEXT NOT NULL REFERENCES kh_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS kh_availability_search_idx ON kh_availability(status, starts_at, business_id, service_id);

CREATE TABLE IF NOT EXISTS kh_service_bookings (
  id TEXT PRIMARY KEY NOT NULL,
  booking_code TEXT NOT NULL UNIQUE,
  availability_id TEXT NOT NULL REFERENCES kh_availability(id),
  business_id TEXT NOT NULL REFERENCES kh_businesses(id),
  customer_user_id TEXT REFERENCES kh_users(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','completed','rejected','expired')),
  idempotency_key TEXT,
  customer_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(customer_user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS kh_service_bookings_customer_idx ON kh_service_bookings(customer_user_id, created_at);
CREATE INDEX IF NOT EXISTS kh_service_bookings_business_idx ON kh_service_bookings(business_id, status, created_at);
CREATE INDEX IF NOT EXISTS kh_service_bookings_slot_idx ON kh_service_bookings(availability_id, status);

CREATE TABLE IF NOT EXISTS kh_lodging_units (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT NOT NULL REFERENCES kh_businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  unit_type TEXT NOT NULL DEFAULT 'room',
  capacity_guests INTEGER NOT NULL DEFAULT 1 CHECK (capacity_guests BETWEEN 1 AND 100),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 1000),
  price_per_night_toman INTEGER CHECK (price_per_night_toman IS NULL OR price_per_night_toman >= 0),
  province TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  latitude REAL,
  longitude REAL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((latitude IS NULL AND longitude IS NULL) OR
         (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))
);
CREATE INDEX IF NOT EXISTS kh_lodging_units_search_idx ON kh_lodging_units(is_active, province, city, business_id);

CREATE TABLE IF NOT EXISTS kh_lodging_bookings (
  id TEXT PRIMARY KEY NOT NULL,
  booking_code TEXT NOT NULL UNIQUE,
  unit_id TEXT NOT NULL REFERENCES kh_lodging_units(id),
  business_id TEXT NOT NULL REFERENCES kh_businesses(id),
  customer_user_id TEXT REFERENCES kh_users(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  guests INTEGER NOT NULL CHECK (guests BETWEEN 1 AND 100),
  units_count INTEGER NOT NULL DEFAULT 1 CHECK (units_count BETWEEN 1 AND 100),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','rejected','expired','completed')),
  hold_expires_at TEXT,
  idempotency_key TEXT,
  customer_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (check_out > check_in),
  UNIQUE(customer_user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS kh_lodging_bookings_dates_idx ON kh_lodging_bookings(unit_id, check_in, check_out, status);
CREATE INDEX IF NOT EXISTS kh_lodging_bookings_customer_idx ON kh_lodging_bookings(customer_user_id, created_at);
CREATE INDEX IF NOT EXISTS kh_lodging_bookings_business_idx ON kh_lodging_bookings(business_id, status, created_at);

-- Privacy-preserving public booking throttles. Only one-way hashes are stored.
CREATE TABLE IF NOT EXISTS kh_public_booking_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  ip_hash TEXT NOT NULL,
  phone_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS kh_public_booking_attempts_ip_idx ON kh_public_booking_attempts(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS kh_public_booking_attempts_phone_idx ON kh_public_booking_attempts(phone_hash, created_at);

CREATE TABLE IF NOT EXISTS kh_reports (
  id TEXT PRIMARY KEY NOT NULL,
  reporter_user_id TEXT REFERENCES kh_users(id),
  business_id TEXT REFERENCES kh_businesses(id),
  service_booking_id TEXT REFERENCES kh_service_bookings(id),
  lodging_booking_id TEXT REFERENCES kh_lodging_bookings(id),
  category TEXT NOT NULL CHECK (category IN ('complaint','fraud','safety','license','content','other')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','resolved','rejected')),
  assigned_to TEXT REFERENCES kh_users(id),
  resolution_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  CHECK (service_booking_id IS NULL OR lodging_booking_id IS NULL)
);
CREATE INDEX IF NOT EXISTS kh_reports_queue_idx ON kh_reports(status, created_at);

CREATE TABLE IF NOT EXISTS kh_admins (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES kh_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('super_admin','moderator','support')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS kh_admin_audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_user_id TEXT REFERENCES kh_users(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS kh_admin_audit_logs_created_idx ON kh_admin_audit_logs(created_at);
CREATE INDEX IF NOT EXISTS kh_admin_audit_logs_actor_idx ON kh_admin_audit_logs(actor_user_id, created_at);


-- Capacity is maintained by SQLite triggers, not by trusting browser counters.
-- Pending and confirmed service bookings consume capacity. Leaving those states releases it.
CREATE TRIGGER IF NOT EXISTS kh_service_booking_capacity_before_insert
BEFORE INSERT ON kh_service_bookings
WHEN NEW.status IN ('pending','confirmed')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM kh_availability a
    JOIN kh_services s ON s.id = a.service_id
    JOIN kh_businesses b ON b.id = a.business_id
    WHERE a.id = NEW.availability_id
      AND a.business_id = NEW.business_id
      AND a.status = 'open'
      AND a.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND s.is_active = 1
      AND b.status = 'approved'
      AND a.reserved_count + NEW.quantity <= a.capacity
  ) THEN RAISE(ABORT, 'SERVICE_CAPACITY_UNAVAILABLE') END;
END;

CREATE TRIGGER IF NOT EXISTS kh_service_booking_capacity_after_insert
AFTER INSERT ON kh_service_bookings
WHEN NEW.status IN ('pending','confirmed')
BEGIN
  UPDATE kh_availability
  SET reserved_count = reserved_count + NEW.quantity
  WHERE id = NEW.availability_id;
END;

-- A booking is tied to the slot/business it was created for. Moving it to another
-- slot would make the capacity counter ambiguous; cancel and create a new booking instead.
CREATE TRIGGER IF NOT EXISTS kh_service_booking_identity_immutable
BEFORE UPDATE OF availability_id, business_id ON kh_service_bookings
WHEN NEW.availability_id <> OLD.availability_id
  OR NEW.business_id <> OLD.business_id
BEGIN
  SELECT RAISE(ABORT, 'SERVICE_BOOKING_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS kh_service_booking_capacity_before_update
BEFORE UPDATE OF status, quantity ON kh_service_bookings
WHEN NEW.status IN ('pending','confirmed')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM kh_availability a
    JOIN kh_services s ON s.id = a.service_id
    JOIN kh_businesses b ON b.id = a.business_id
    WHERE a.id = NEW.availability_id
      AND a.business_id = NEW.business_id
      AND a.status = 'open'
      AND a.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND s.is_active = 1
      AND b.status = 'approved'
      AND a.reserved_count
          - CASE WHEN OLD.status IN ('pending','confirmed') THEN OLD.quantity ELSE 0 END
          + NEW.quantity <= a.capacity
  ) THEN RAISE(ABORT, 'SERVICE_CAPACITY_UNAVAILABLE') END;
END;

CREATE TRIGGER IF NOT EXISTS kh_service_booking_capacity_after_update
AFTER UPDATE OF status, quantity ON kh_service_bookings
BEGIN
  UPDATE kh_availability
  SET reserved_count = reserved_count
    - CASE WHEN OLD.status IN ('pending','confirmed') THEN OLD.quantity ELSE 0 END
    + CASE WHEN NEW.status IN ('pending','confirmed') THEN NEW.quantity ELSE 0 END
  WHERE id = NEW.availability_id;
END;

CREATE TRIGGER IF NOT EXISTS kh_service_booking_capacity_after_delete
AFTER DELETE ON kh_service_bookings
WHEN OLD.status IN ('pending','confirmed')
BEGIN
  UPDATE kh_availability
  SET reserved_count = reserved_count - OLD.quantity
  WHERE id = OLD.availability_id;
END;

-- Lodging capacity is checked against overlapping stays. A pending booking consumes
-- inventory only while its temporary hold is valid; a confirmed booking always consumes it.
CREATE TRIGGER IF NOT EXISTS kh_lodging_booking_capacity_before_insert
BEFORE INSERT ON kh_lodging_bookings
WHEN NEW.status IN ('pending','confirmed')
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM kh_lodging_units u
    JOIN kh_businesses b ON b.id = u.business_id
    WHERE u.id = NEW.unit_id
      AND u.business_id = NEW.business_id
      AND u.is_active = 1
      AND b.status = 'approved'
      AND (
        SELECT COALESCE(SUM(x.units_count), 0)
        FROM kh_lodging_bookings x
        WHERE x.unit_id = NEW.unit_id
          AND x.id <> NEW.id
          AND x.check_in < NEW.check_out
          AND x.check_out > NEW.check_in
          AND (
            x.status = 'confirmed'
            OR (x.status = 'pending' AND x.hold_expires_at IS NOT NULL
                AND x.hold_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          )
      ) + NEW.units_count <= u.quantity
  ) THEN RAISE(ABORT, 'LODGING_CAPACITY_UNAVAILABLE') END;
END;

CREATE TRIGGER IF NOT EXISTS kh_lodging_booking_capacity_before_update
BEFORE UPDATE OF unit_id, business_id, check_in, check_out, units_count, status, hold_expires_at
ON kh_lodging_bookings
WHEN NEW.status IN ('pending','confirmed')
BEGIN
  SELECT CASE WHEN NEW.status = 'confirmed' AND OLD.status = 'pending'
    AND (NEW.hold_expires_at IS NULL
      OR NEW.hold_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    THEN RAISE(ABORT, 'LODGING_HOLD_EXPIRED') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM kh_lodging_units u
    JOIN kh_businesses b ON b.id = u.business_id
    WHERE u.id = NEW.unit_id
      AND u.business_id = NEW.business_id
      AND u.is_active = 1
      AND b.status = 'approved'
      AND (
        SELECT COALESCE(SUM(x.units_count), 0)
        FROM kh_lodging_bookings x
        WHERE x.unit_id = NEW.unit_id
          AND x.id <> NEW.id
          AND x.check_in < NEW.check_out
          AND x.check_out > NEW.check_in
          AND (
            x.status = 'confirmed'
            OR (x.status = 'pending' AND x.hold_expires_at IS NOT NULL
                AND x.hold_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          )
      ) + NEW.units_count <= u.quantity
  ) THEN RAISE(ABORT, 'LODGING_CAPACITY_UNAVAILABLE') END;
END;
