// KHALIJA ONLY: customer booking creation and private manager booking operations.
// This module requires an explicitly injected dedicated D1 database and is not
// connected to the production Worker.
import { readSessionCookie, sha256Hex, verifyCsrfToken } from "./auth-crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});
const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
const iranPhone = value => {
  const p = clean(value, 24).replace(/[\s()-]/g, "");
  if (/^09\d{9}$/.test(p)) return "+98" + p.slice(1);
  if (/^\+989\d{9}$/.test(p)) return p;
  return null;
};
// Service reservations are instants; lodging uses Tehran-local Gregorian calendar days.
 // Keep these parsers separate so timezone conversion cannot shift a hotel night.
export function normalizeBookingDate(value) {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
      ? day.toISOString()
      : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
export function normalizeLodgingDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
    ? value
    : null;
}

export function iranCalendarDate(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || "";
  return part("year") + "-" + part("month") + "-" + part("day");
}
export function isLodgingHoldActive(holdExpiresAt, now) {
  const expiry = typeof holdExpiresAt === "string" ? Date.parse(holdExpiresAt) : NaN;
  return Number.isFinite(expiry) && expiry > now.getTime();
}
// Explicit state machine: pending reservations must never jump directly to completed.
export function isAllowedBookingTransition(current, next) {
  return (current === "pending" && ["confirmed", "cancelled", "rejected"].includes(next)) ||
    (current === "confirmed" && ["cancelled", "completed"].includes(next));
}

const makeCode = cryptoImpl => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join("");
};

export function createKhalijaBookingHandlers({ db, cryptoImpl = globalThis.crypto, clock = () => new Date() } = {}) {
  const ready = () => Boolean(db && typeof db.prepare === "function" && cryptoImpl?.subtle &&
    typeof cryptoImpl.randomUUID === "function" && typeof cryptoImpl.getRandomValues === "function");

  async function sessionFor(request) {
    const token = readSessionCookie(request);
    if (!token) return null;
    const hash = await sha256Hex(token, cryptoImpl);
    return db.prepare(
      "SELECT s.user_id, s.csrf_token_hash, u.status FROM kh_sessions s " +
      "JOIN kh_users u ON u.id = s.user_id WHERE s.token_hash = ? " +
      "AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
    ).bind(hash, clock().toISOString()).first();
  }

  async function managerFor(request, businessId, requireCsrf = true, allowStaff = false) {
    const session = await sessionFor(request);
    if (!session || session.status !== "active") return { error: json({ error: "authentication_required" }, 401) };
    if (requireCsrf && !await verifyCsrfToken(request.headers.get("x-khalija-csrf") || "", session.csrf_token_hash, cryptoImpl)) {
      return { error: json({ error: "csrf_failed" }, 403) };
    }
    const member = await db.prepare(
      "SELECT b.id, b.owner_user_id, m.role FROM kh_businesses b " +
      "LEFT JOIN kh_business_members m ON m.business_id = b.id AND m.user_id = ? " +
      "WHERE b.id = ? LIMIT 1"
    ).bind(session.user_id, businessId).first();
    if (!member || (member.owner_user_id !== session.user_id && member.role !== "manager" &&
        !(allowStaff && member.role === "staff"))) {
      return { error: json({ error: "business_access_denied" }, 403) };
    }
    return { session, member };
  }

  async function applyPublicBookingLimit(request, phone) {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const ipHash = await sha256Hex("ip:" + ip, cryptoImpl);
    const phoneHash = await sha256Hex("phone:" + phone, cryptoImpl);
    const now = clock().toISOString();
    const cutoff = new Date(clock().getTime() - 24 * 3600000).toISOString();
    await db.prepare("DELETE FROM kh_public_booking_attempts WHERE created_at < ?").bind(cutoff).run();
    const hourAgo = new Date(clock().getTime() - 3600000).toISOString();
    const inserted = await db.prepare(
      "INSERT INTO kh_public_booking_attempts (id, ip_hash, phone_hash, created_at) " +
      "SELECT ?, ?, ?, ? WHERE " +
      "(SELECT COUNT(*) FROM kh_public_booking_attempts WHERE ip_hash = ? AND created_at > ?) < 10 " +
      "AND (SELECT COUNT(*) FROM kh_public_booking_attempts WHERE phone_hash = ? AND created_at > ?) < 3"
    ).bind(cryptoImpl.randomUUID(), ipHash, phoneHash, now,
      ipHash, hourAgo, phoneHash, hourAgo).run();
    return (inserted?.meta?.changes ?? inserted?.changes ?? 0) === 1;
  }

  async function createServiceBooking({ request, body }) {
    if (!ready()) return json({ error: "booking_unavailable" }, 503);
    const availabilityId = clean(body?.availabilityId, 80);
    const customerName = clean(body?.customerName, 100);
    const customerPhone = iranPhone(body?.customerPhone);
    const note = clean(body?.customerNote, 500);
    const quantity = body?.quantity === undefined ? 1 : Number(body.quantity);
    if (!availabilityId || customerName.length < 2 || !customerPhone ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      return json({ error: "invalid_booking_details" }, 400);
    }
    if (!await applyPublicBookingLimit(request, customerPhone)) return json({ error: "booking_rate_limited" }, 429);
    const slot = await db.prepare(
      "SELECT a.id, a.business_id, a.starts_at, a.ends_at, a.status, a.capacity, a.reserved_count, " +
      "s.title AS service_title, b.title AS business_title " +
      "FROM kh_availability a JOIN kh_services s ON s.id = a.service_id " +
      "JOIN kh_businesses b ON b.id = a.business_id " +
      "WHERE a.id = ? AND a.status = 'open' AND a.starts_at > ? AND s.is_active = 1 " +
      "AND b.status = 'approved' LIMIT 1"
    ).bind(availabilityId, clock().toISOString()).first();
    if (!slot) return json({ error: "availability_unavailable" }, 404);
    const user = await sessionFor(request);
    const userId = user?.status === "active" ? user.user_id : null;
    const id = cryptoImpl.randomUUID();
    const code = makeCode(cryptoImpl);
    try {
      await db.prepare(
        "INSERT INTO kh_service_bookings " +
        "(id, booking_code, availability_id, business_id, customer_user_id, customer_name, customer_phone, quantity, customer_note) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(id, code, availabilityId, slot.business_id, userId, customerName, customerPhone, quantity, note).run();
    } catch (error) {
      const message = String(error?.message || "");
      if (message.includes("SERVICE_CAPACITY_UNAVAILABLE")) return json({ error: "capacity_unavailable" }, 409);
      return json({ error: "booking_not_created" }, 409);
    }
    return json({
      ok: true,
      booking: {
        id, bookingCode: code, status: "pending", quantity,
        businessTitle: slot.business_title, serviceTitle: slot.service_title,
        startsAt: slot.starts_at, endsAt: slot.ends_at
      }
    }, 201);
  }

  async function createLodgingBooking({ request, body }) {
    if (!ready()) return json({ error: "booking_unavailable" }, 503);
    const unitId = clean(body?.unitId, 80);
    const customerName = clean(body?.customerName, 100);
    const customerPhone = iranPhone(body?.customerPhone);
    const checkIn = normalizeLodgingDate(body?.checkIn);
    const checkOut = normalizeLodgingDate(body?.checkOut);
    const guests = Number(body?.guests);
    const unitsCount = body?.unitsCount === undefined ? 1 : Number(body.unitsCount);
    const note = clean(body?.customerNote, 500);
    if (!unitId || customerName.length < 2 || !customerPhone || !checkIn || !checkOut ||
        checkIn < iranCalendarDate(clock()) ||
        checkOut <= checkIn || !Number.isInteger(guests) || guests < 1 ||
        guests > 100 || !Number.isInteger(unitsCount) || unitsCount < 1 || unitsCount > 20) {
      return json({ error: "invalid_lodging_booking_details" }, 400);
    }
    if (!await applyPublicBookingLimit(request, customerPhone)) return json({ error: "booking_rate_limited" }, 429);
    const unit = await db.prepare(
      "SELECT u.id, u.business_id, u.title, u.capacity_guests, u.quantity, b.title AS business_title " +
      "FROM kh_lodging_units u JOIN kh_businesses b ON b.id = u.business_id " +
      "WHERE u.id = ? AND u.is_active = 1 AND b.status = 'approved' LIMIT 1"
    ).bind(unitId).first();
    if (!unit) return json({ error: "lodging_unavailable" }, 404);
    if (guests > unit.capacity_guests * unitsCount) return json({ error: "guest_capacity_exceeded" }, 400);
    const user = await sessionFor(request);
    const userId = user?.status === "active" ? user.user_id : null;
    const id = cryptoImpl.randomUUID();
    const code = makeCode(cryptoImpl);
    const now = clock();
    const holdExpiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
    try {
      await db.prepare(
        "INSERT INTO kh_lodging_bookings " +
        "(id, booking_code, unit_id, business_id, customer_user_id, customer_name, customer_phone, " +
        "check_in, check_out, guests, units_count, hold_expires_at, customer_note) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(id, code, unitId, unit.business_id, userId, customerName, customerPhone,
        checkIn, checkOut, guests, unitsCount, holdExpiresAt, note).run();
    } catch (error) {
      const message = String(error?.message || "");
      if (message.includes("LODGING_CAPACITY_UNAVAILABLE")) return json({ error: "lodging_capacity_unavailable" }, 409);
      return json({ error: "lodging_booking_not_created" }, 409);
    }
    return json({
      ok: true,
      booking: {
        id, bookingCode: code, status: "pending", unitTitle: unit.title,
        businessTitle: unit.business_title, checkIn, checkOut, guests, unitsCount, holdExpiresAt
      }
    }, 201);
  }

  async function getBusinessBookings({ request, params }) {
    if (!ready()) return json({ error: "booking_unavailable" }, 503);
    const [businessId] = params;
    const auth = await managerFor(request, businessId, false, true);
    if (auth.error) return auth.error;
    const isStaff = auth.member.owner_user_id !== auth.session.user_id && auth.member.role === "staff";
    const result = isStaff
      ? await db.prepare(
          "SELECT b.id, b.status, b.quantity, b.created_at, a.starts_at, a.ends_at, s.title AS service_title " +
          "FROM kh_service_bookings b JOIN kh_availability a ON a.id = b.availability_id " +
          "JOIN kh_services s ON s.id = a.service_id WHERE b.business_id = ? " +
          "ORDER BY b.created_at DESC LIMIT 100"
        ).bind(businessId).all()
      : await db.prepare(
          "SELECT b.id, b.booking_code, b.status, b.quantity, b.customer_name, b.customer_phone, " +
          "b.customer_note, b.created_at, a.starts_at, a.ends_at, s.title AS service_title " +
          "FROM kh_service_bookings b JOIN kh_availability a ON a.id = b.availability_id " +
          "JOIN kh_services s ON s.id = a.service_id WHERE b.business_id = ? " +
          "ORDER BY b.created_at DESC LIMIT 100"
        ).bind(businessId).all();
    return json({ items: result.results || [], staffView: isStaff });
  }

  async function getBusinessLodgingBookings({ request, params }) {
    if (!ready()) return json({ error: "booking_unavailable" }, 503);
    const [businessId] = params;
    const auth = await managerFor(request, businessId, false, true);
    if (auth.error) return auth.error;
    const isStaff = auth.member.owner_user_id !== auth.session.user_id && auth.member.role === "staff";
    const result = isStaff
      ? await db.prepare(
          "SELECT id, status, check_in, check_out, guests, units_count, created_at " +
          "FROM kh_lodging_bookings WHERE business_id = ? ORDER BY created_at DESC LIMIT 100"
        ).bind(businessId).all()
      : await db.prepare(
          "SELECT id, booking_code, status, customer_name, customer_phone, check_in, check_out, " +
          "guests, units_count, customer_note, hold_expires_at, created_at " +
          "FROM kh_lodging_bookings WHERE business_id = ? ORDER BY created_at DESC LIMIT 100"
        ).bind(businessId).all();
    return json({ items: result.results || [], staffView: isStaff });
  }

  async function updateBookingStatus({ request, body, params }) {
    if (!ready()) return json({ error: "booking_unavailable" }, 503);
    const [bookingId] = params;
    const status = body?.status;
    if (!["confirmed", "cancelled", "rejected", "completed"].includes(status)) {
      return json({ error: "invalid_booking_status" }, 400);
    }
    const service = await db.prepare(
      "SELECT id, business_id, status FROM kh_service_bookings WHERE id = ? LIMIT 1"
    ).bind(bookingId).first();
    if (service) {
      const auth = await managerFor(request, service.business_id, true, false);
      if (auth.error) return auth.error;
      if (!isAllowedBookingTransition(service.status, status)) {
        return json({ error: "booking_status_conflict" }, 409);
      }
      const updated = await db.prepare(
        "UPDATE kh_service_bookings SET status = ?, updated_at = ? " +
        "WHERE id = ? AND business_id = ? AND status = ?"
      ).bind(status, clock().toISOString(), bookingId, service.business_id, service.status).run();
      if ((updated?.meta?.changes ?? updated?.changes ?? 0) !== 1) return json({ error: "booking_status_conflict" }, 409);
      return json({ ok: true, bookingType: "service", status });
    }

    const lodging = await db.prepare(
      "SELECT id, business_id, status, hold_expires_at FROM kh_lodging_bookings WHERE id = ? LIMIT 1"
    ).bind(bookingId).first();
    if (!lodging) return json({ error: "booking_not_found" }, 404);
    const auth = await managerFor(request, lodging.business_id, true, false);
    if (auth.error) return auth.error;
    if (!isAllowedBookingTransition(lodging.status, status)) {
      return json({ error: "booking_status_conflict" }, 409);
    }
    if (status === "confirmed" && lodging.status === "pending" &&
        !isLodgingHoldActive(lodging.hold_expires_at, clock())) {
      return json({ error: "lodging_hold_expired" }, 409);
    }
    try {
      const updated = await db.prepare(
        "UPDATE kh_lodging_bookings SET status = ?, updated_at = ? " +
        "WHERE id = ? AND business_id = ? AND status = ? " +
        "AND (? <> 'confirmed' OR status <> 'pending' OR " +
        "(hold_expires_at IS NOT NULL AND hold_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')))"
      ).bind(status, clock().toISOString(), bookingId, lodging.business_id, lodging.status, status).run();
      if ((updated?.meta?.changes ?? updated?.changes ?? 0) !== 1) return json({ error: "booking_status_conflict" }, 409);
    } catch (error) {
      if (String(error?.message || "").includes("LODGING_HOLD_EXPIRED")) {
        return json({ error: "lodging_hold_expired" }, 409);
      }
      if (String(error?.message || "").includes("LODGING_CAPACITY_UNAVAILABLE")) {
        return json({ error: "lodging_capacity_unavailable" }, 409);
      }
      return json({ error: "lodging_booking_update_failed" }, 409);
    }
    return json({ ok: true, bookingType: "lodging", status });
  }

  return {
    service_booking_create: createServiceBooking,
    lodging_booking_create: createLodgingBooking,
    business_collection_get_bookings: getBusinessBookings,
    "business_collection_get_lodging-bookings": getBusinessLodgingBookings,
    booking_status_update: updateBookingStatus
  };
}
