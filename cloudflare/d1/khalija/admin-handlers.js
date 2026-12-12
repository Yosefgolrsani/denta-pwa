// KHALIJA ONLY: read-only platform administration handlers for the isolated D1 API.
// No mutation endpoints are implemented here. Every request resolves an active D1
// session and active kh_admins membership server-side; browser-supplied roles are ignored.
import { readSessionCookie, sha256Hex } from "./auth-crypto.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function pageArgs(url) {
  const rawLimit = Number(url.searchParams.get("limit") || 50);
  const rawOffset = Number(url.searchParams.get("offset") || 0);
  return {
    limit: Number.isInteger(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50,
    offset: Number.isInteger(rawOffset) ? Math.min(100000, Math.max(0, rawOffset)) : 0
  };
}

function statusFilter(url, allowed) {
  const value = url.searchParams.get("status");
  return value && allowed.includes(value) ? value : null;
}

export function createKhalijaAdminHandlers({
  db,
  cryptoImpl = globalThis.crypto,
  clock = () => new Date()
} = {}) {
  const ready = () => Boolean(
    db && typeof db.prepare === "function" &&
    cryptoImpl?.subtle && typeof cryptoImpl.getRandomValues === "function"
  );

  async function authorize(request) {
    if (!ready()) return { response: json({ error: "admin_unavailable" }, 503) };
    const token = readSessionCookie(request);
    if (!token) return { response: json({ error: "authentication_required" }, 401) };
    const tokenHash = await sha256Hex(token, cryptoImpl);
    const session = await db.prepare(
      "SELECT s.id, s.user_id, s.csrf_token_hash, s.expires_at, u.status AS user_status " +
      "FROM kh_sessions s JOIN kh_users u ON u.id = s.user_id " +
      "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? " +
      "AND u.status = 'active' LIMIT 1"
    ).bind(tokenHash, clock().toISOString()).first();
    if (!session) return { response: json({ error: "authentication_required" }, 401) };
    const admin = await db.prepare(
      "SELECT role, is_active FROM kh_admins WHERE user_id = ? LIMIT 1"
    ).bind(session.user_id).first();
    if (!admin || admin.is_active !== 1 ||
        !["super_admin", "moderator", "support"].includes(admin.role)) {
      return { response: json({ error: "admin_access_denied" }, 403) };
    }
    return { session, admin };
  }

  async function dashboard() {
    const [businesses, serviceBookings, lodgingBookings, capacities, reports] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS total, SUM(status = 'pending') AS pending, SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected, SUM(status = 'suspended') AS suspended FROM kh_businesses").first(),
      db.prepare("SELECT COUNT(*) AS total, SUM(status = 'pending') AS pending FROM kh_service_bookings").first(),
      db.prepare("SELECT COUNT(*) AS total, SUM(status = 'pending') AS pending FROM kh_lodging_bookings").first(),
      db.prepare("SELECT COUNT(*) AS total FROM kh_availability WHERE status = 'open' AND starts_at > ?").bind(clock().toISOString()).first(),
      db.prepare("SELECT COUNT(*) AS total FROM kh_reports WHERE status IN ('open','under_review')").first()
    ]);
    return {
      businesses: businesses || {},
      bookings: {
        total: Number(serviceBookings?.total || 0) + Number(lodgingBookings?.total || 0),
        pending: Number(serviceBookings?.pending || 0) + Number(lodgingBookings?.pending || 0),
        service: serviceBookings || {},
        lodging: lodgingBookings || {}
      },
      openFutureCapacities: Number(capacities?.total || 0),
      reportsAwaitingReview: Number(reports?.total || 0)
    };
  }

  async function collection({ url, params }) {
    const kind = params[0];
    const { limit, offset } = pageArgs(url);
    const status = statusFilter(url, {
      businesses: ["draft", "pending", "approved", "rejected", "suspended"],
      bookings: ["pending", "confirmed", "cancelled", "completed", "rejected", "expired"],
      availability: ["open", "closed", "cancelled"],
      reports: ["open", "under_review", "resolved", "rejected"]
    }[kind] || []);
    let statement;
    let values = [];
    if (kind === "businesses") {
      statement = "SELECT b.id, b.title, b.category_id, b.province, b.city, b.status, b.verification_status, b.created_at, b.updated_at FROM kh_businesses b";
      if (status) { statement += " WHERE b.status = ?"; values.push(status); }
      statement += " ORDER BY b.created_at DESC, b.id LIMIT ? OFFSET ?";
    } else if (kind === "bookings") {
      // Deliberately omit customer phone and notes from the central list response.
      statement = "SELECT id, booking_code, business_id, 'service' AS booking_kind, customer_name, status, created_at, updated_at FROM kh_service_bookings";
      if (status) { statement += " WHERE status = ?"; values.push(status); }
      statement += " UNION ALL SELECT id, booking_code, business_id, 'lodging' AS booking_kind, customer_name, status, created_at, updated_at FROM kh_lodging_bookings";
      if (status) statement += " WHERE status = ?";
      if (status) values.push(status);
      statement += " ORDER BY created_at DESC, id LIMIT ? OFFSET ?";
    } else if (kind === "availability") {
      statement = "SELECT a.id, a.business_id, b.title AS business_title, a.service_id, s.title AS service_title, a.starts_at, a.ends_at, a.capacity, a.reserved_count, a.status FROM kh_availability a JOIN kh_businesses b ON b.id = a.business_id JOIN kh_services s ON s.id = a.service_id";
      if (status) { statement += " WHERE a.status = ?"; values.push(status); }
      statement += " ORDER BY a.starts_at DESC, a.id LIMIT ? OFFSET ?";
    } else if (kind === "members") {
      statement = "SELECT m.business_id, b.title AS business_title, m.user_id, m.role, m.created_at FROM kh_business_members m JOIN kh_businesses b ON b.id = m.business_id ORDER BY m.created_at DESC, m.business_id, m.user_id LIMIT ? OFFSET ?";
    } else if (kind === "reports") {
      statement = "SELECT r.id, r.business_id, b.title AS business_title, r.category, r.description, r.status, r.assigned_to, r.created_at, r.resolved_at FROM kh_reports r LEFT JOIN kh_businesses b ON b.id = r.business_id";
      if (status) { statement += " WHERE r.status = ?"; values.push(status); }
      statement += " ORDER BY r.created_at DESC, r.id LIMIT ? OFFSET ?";
    } else if (kind === "audit-logs") {
      statement = "SELECT id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at FROM kh_admin_audit_logs ORDER BY created_at DESC, id LIMIT ? OFFSET ?";
    } else {
      return json({ error: "not_found" }, 404);
    }
    values.push(limit, offset);
    const result = await db.prepare(statement).bind(...values).all();
    return json({
      items: result?.results || [],
      page: { limit, offset, returned: (result?.results || []).length }
    });
  }

  async function adminDashboard(context) {
    const auth = await authorize(context.request);
    if (auth.response) return auth.response;
    return json({ ok: true, role: auth.admin.role, summary: await dashboard() });
  }

  async function adminCollection(context) {
    const auth = await authorize(context.request);
    if (auth.response) return auth.response;
    // Support has read-only access, but no customer phone or private identity fields
    // are selected by any central list query.
    return collection(context);
  }

  return {
    admin_dashboard: adminDashboard,
    admin_collection: adminCollection
  };
}
