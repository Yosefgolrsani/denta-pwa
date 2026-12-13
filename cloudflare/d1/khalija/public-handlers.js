// KHALIJA ONLY: public discovery and authenticated report handlers for dedicated D1.
import { readSessionCookie, sha256Hex, verifyCsrfToken } from "./auth-crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});
const clean = (v, max) => typeof v === "string" ? v.trim().slice(0, max) : "";
const page = url => {
  const limit = Number(url.searchParams.get("limit") || 20);
  const offset = Number(url.searchParams.get("offset") || 0);
  return {
    limit: Number.isInteger(limit) ? Math.min(50, Math.max(1, limit)) : 20,
    offset: Number.isInteger(offset) ? Math.min(10000, Math.max(0, offset)) : 0
  };
};
const validDate = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
};

export function createKhalijaPublicHandlers({ db, cryptoImpl = globalThis.crypto, clock = () => new Date() } = {}) {
  const ready = () => Boolean(db && typeof db.prepare === "function" && cryptoImpl?.subtle);
  async function categories() {
    if (!ready()) return json({ error: "database_unavailable" }, 503);
    const result = await db.prepare(
      "SELECT id, parent_id, slug, title_fa, kind FROM kh_categories WHERE is_active = 1 ORDER BY sort_order, title_fa"
    ).all();
    return json({ items: result.results || [] });
  }

  async function searchServices({ url }) {
    if (!ready()) return json({ error: "database_unavailable" }, 503);
    const { limit, offset } = page(url);
    const q = clean(url.searchParams.get("q"), 80);
    const province = clean(url.searchParams.get("province"), 80);
    const city = clean(url.searchParams.get("city"), 80);
    const category = clean(url.searchParams.get("category"), 80);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const now = clock().toISOString();
    const where = [
      "b.status = 'approved'", "s.is_active = 1", "a.status = 'open'",
      "a.starts_at > ?", "a.reserved_count < a.capacity"
    ];
    const args = [now];
    if (province) { where.push("b.province = ?"); args.push(province); }
    if (city) { where.push("b.city = ?"); args.push(city); }
    if (category) { where.push("(c.slug = ? OR c.id = ?)"); args.push(category, category); }
    if (q) {
      where.push("(b.title LIKE ? ESCAPE '\\' OR b.description LIKE ? ESCAPE '\\' OR s.title LIKE ? ESCAPE '\\' OR s.description LIKE ? ESCAPE '\\')");
      const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
      args.push(like, like, like, like);
    }
    const start = from && validDate(from);
    const end = to && validDate(to);
    if (from && !start || to && !end) return json({ error: "invalid_date_filter" }, 400);
    if (start && end && end < start) return json({ error: "invalid_date_range" }, 400);
    if (start) { where.push("substr(a.starts_at,1,10) >= ?"); args.push(start); }
    if (end) { where.push("substr(a.starts_at,1,10) <= ?"); args.push(end); }
    const sql = "SELECT a.id AS availability_id, b.id AS business_id, b.title AS business_title, " +
      "b.province, b.city, b.address, b.latitude, b.longitude, c.slug AS category, c.title_fa AS category_title, " +
      "s.id AS service_id, s.title AS service_title, s.duration_minutes, s.price_toman, " +
      "a.starts_at, a.ends_at, (a.capacity - a.reserved_count) AS capacity_remaining " +
      "FROM kh_availability a JOIN kh_services s ON s.id = a.service_id " +
      "JOIN kh_businesses b ON b.id = a.business_id LEFT JOIN kh_categories c ON c.id = b.category_id " +
      "WHERE " + where.join(" AND ") + " ORDER BY a.starts_at ASC LIMIT ? OFFSET ?";
    const result = await db.prepare(sql).bind(...args, limit, offset).all();
    return json({ items: result.results || [], limit, offset });
  }

  async function searchLodging({ url }) {
    if (!ready()) return json({ error: "database_unavailable" }, 503);
    const { limit, offset } = page(url);
    const province = clean(url.searchParams.get("province"), 80);
    const city = clean(url.searchParams.get("city"), 80);
    const q = clean(url.searchParams.get("q"), 80);
    const checkIn = validDate(url.searchParams.get("check_in"));
    const checkOut = validDate(url.searchParams.get("check_out"));
    if (url.searchParams.has("check_in") && !checkIn || url.searchParams.has("check_out") && !checkOut) {
      return json({ error: "invalid_date_filter" }, 400);
    }
    if ((checkIn && !checkOut) || (!checkIn && checkOut) || (checkIn && checkOut && checkOut <= checkIn)) {
      return json({ error: "valid_check_in_and_check_out_required" }, 400);
    }
    const guestsRaw = url.searchParams.get("guests");
    const guests = guestsRaw === null ? 1 : Number(guestsRaw);
    if (!Number.isInteger(guests) || guests < 1 || guests > 100) return json({ error: "invalid_guest_count" }, 400);
    const where = ["u.is_active = 1", "b.status = 'approved'"];
    const args = [];
    if (province) { where.push("u.province = ?"); args.push(province); }
    if (city) { where.push("u.city = ?"); args.push(city); }
    if (q) {
      where.push("(b.title LIKE ? ESCAPE '\\' OR u.title LIKE ? ESCAPE '\\' OR b.description LIKE ? ESCAPE '\\')");
      const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
      args.push(like, like, like);
    }
    let availabilityExpr = "u.quantity";
    const selectArgs = [];
    if (checkIn && checkOut) {
      const now = clock().toISOString();
      where.push("NOT EXISTS (SELECT 1 FROM kh_lodging_bookings x WHERE x.unit_id = u.id " +
        "AND x.check_in < ? AND x.check_out > ? AND (x.status = 'confirmed' OR " +
        "(x.status = 'pending' AND x.hold_expires_at IS NOT NULL AND x.hold_expires_at > ?)) " +
        "GROUP BY x.unit_id HAVING COALESCE(SUM(x.units_count),0) >= u.quantity)");
      args.push(checkOut, checkIn, now);
      availabilityExpr = "(u.quantity - COALESCE((SELECT SUM(x.units_count) FROM kh_lodging_bookings x " +
        "WHERE x.unit_id = u.id AND x.check_in < ? AND x.check_out > ? AND " +
        "(x.status = 'confirmed' OR (x.status = 'pending' AND x.hold_expires_at IS NOT NULL AND x.hold_expires_at > ?))),0))";
      selectArgs.push(checkOut, checkIn, now);
    }
    // Compute date-specific remaining inventory first, then compare total guest
    // capacity across all remaining units. This supports groups needing multiple rooms.
    const sql = "SELECT * FROM (SELECT u.id AS unit_id, b.id AS business_id, b.title AS business_title, " +
      "u.title AS unit_title, u.unit_type, u.capacity_guests, u.price_per_night_toman, " +
      "u.province, u.city, u.address, u.latitude, u.longitude, " + availabilityExpr + " AS units_remaining " +
      "FROM kh_lodging_units u JOIN kh_businesses b ON b.id = u.business_id " +
      "WHERE " + where.join(" AND ") + ") AS available " +
      "WHERE (available.capacity_guests * available.units_remaining) >= ? " +
      "ORDER BY available.price_per_night_toman IS NULL, available.price_per_night_toman LIMIT ? OFFSET ?";
    // SELECT placeholders occur before WHERE placeholders in SQL text.
    const sqlArgs = [...selectArgs, ...args, guests, limit, offset];
    const result = await db.prepare(sql).bind(...sqlArgs).all();
    return json({ items: result.results || [], checkIn, checkOut, guests, limit, offset });
  }

  async function createReport({ request, body }) {
    if (!ready()) return json({ error: "database_unavailable" }, 503);
    const token = readSessionCookie(request);
    if (!token) return json({ error: "authentication_required" }, 401);
    const tokenHash = await sha256Hex(token, cryptoImpl);
    const session = await db.prepare(
      "SELECT s.user_id, s.csrf_token_hash FROM kh_sessions s JOIN kh_users u ON u.id=s.user_id " +
      "WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.status='active' LIMIT 1"
    ).bind(tokenHash, clock().toISOString()).first();
    if (!session) return json({ error: "authentication_required" }, 401);
    const csrf = request.headers.get("x-khalija-csrf") || "";
    if (!await verifyCsrfToken(csrf, session.csrf_token_hash, cryptoImpl)) return json({ error: "csrf_failed" }, 403);
    const category = clean(body?.category, 24);
    const description = clean(body?.description, 2000);
    const businessId = clean(body?.business_id, 64) || null;
    const serviceBookingId = clean(body?.service_booking_id, 64) || null;
    const lodgingBookingId = clean(body?.lodging_booking_id, 64) || null;
    if (!["complaint","fraud","safety","license","content","other"].includes(category) ||
        description.length < 10 || (serviceBookingId && lodgingBookingId)) {
      return json({ error: "invalid_report" }, 400);
    }
    if (serviceBookingId) {
      const booking = await db.prepare("SELECT business_id, customer_user_id FROM kh_service_bookings WHERE id=? LIMIT 1").bind(serviceBookingId).first();
      if (!booking || booking.customer_user_id !== session.user_id || (businessId && businessId !== booking.business_id)) {
        return json({ error: "report_target_not_found" }, 404);
      }
    }
    if (lodgingBookingId) {
      const booking = await db.prepare("SELECT business_id, customer_user_id FROM kh_lodging_bookings WHERE id=? LIMIT 1").bind(lodgingBookingId).first();
      if (!booking || booking.customer_user_id !== session.user_id || (businessId && businessId !== booking.business_id)) {
        return json({ error: "report_target_not_found" }, 404);
      }
    }
    if (businessId) {
      const business = await db.prepare("SELECT id FROM kh_businesses WHERE id=? LIMIT 1").bind(businessId).first();
      if (!business) return json({ error: "report_target_not_found" }, 404);
    }
    const id = cryptoImpl.randomUUID();
    await db.prepare(
      "INSERT INTO kh_reports (id, reporter_user_id, business_id, service_booking_id, lodging_booking_id, category, description) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, session.user_id, businessId, serviceBookingId, lodgingBookingId, category, description).run();
    return json({ ok: true, report: { id, status: "open" } }, 201);
  }

  return {
    categories,
    search_services: searchServices,
    search_lodging: searchLodging,
    report_create: createReport
  };
}
