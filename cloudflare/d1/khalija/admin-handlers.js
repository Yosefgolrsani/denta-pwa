// KHALIJA ONLY: isolated D1 platform administration handlers.
// Read operations and narrowly scoped, audited business/report mutations live here.
// This module is not connected to worker.js or any production database.
import { readSessionCookie, sha256Hex, verifyCsrfToken } from "./auth-crypto.js";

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
const changed = result => Number(result?.meta?.changes ?? result?.changes ?? 0);

export function createKhalijaAdminHandlers({
  db, cryptoImpl = globalThis.crypto, clock = () => new Date()
} = {}) {
  const ready = () => Boolean(db && typeof db.prepare === "function" &&
    typeof db.batch === "function" && cryptoImpl?.subtle &&
    typeof cryptoImpl.getRandomValues === "function" &&
    typeof cryptoImpl.randomUUID === "function");

  async function authorize(request, write = false) {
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
    if (write && !await verifyCsrfToken(
      request.headers.get("x-khalija-csrf") || "", session.csrf_token_hash, cryptoImpl
    )) return { response: json({ error: "csrf_failed" }, 403) };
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
        service: serviceBookings || {}, lodging: lodgingBookings || {}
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
    let statement, values = [];
    if (kind === "businesses") {
      statement = "SELECT b.id, b.title, b.category_id, b.province, b.city, b.status, b.verification_status, b.created_at, b.updated_at FROM kh_businesses b";
      if (status) { statement += " WHERE b.status = ?"; values.push(status); }
      statement += " ORDER BY b.created_at DESC, b.id LIMIT ? OFFSET ?";
    } else if (kind === "bookings") {
      statement = "SELECT id, booking_code, business_id, 'service' AS booking_kind, customer_name, status, created_at, updated_at FROM kh_service_bookings";
      if (status) { statement += " WHERE status = ?"; values.push(status); }
      statement += " UNION ALL SELECT id, booking_code, business_id, 'lodging' AS booking_kind, customer_name, status, created_at, updated_at FROM kh_lodging_bookings";
      if (status) { statement += " WHERE status = ?"; values.push(status); }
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
    } else if (kind === "admins") {
      statement = "SELECT a.user_id, u.display_name, u.status AS user_status, a.role, a.is_active, a.created_at FROM kh_admins a JOIN kh_users u ON u.id = a.user_id ORDER BY a.created_at DESC, a.user_id LIMIT ? OFFSET ?";
    } else if (kind === "audit-logs") {
      statement = "SELECT id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at FROM kh_admin_audit_logs ORDER BY created_at DESC, id LIMIT ? OFFSET ?";
    } else return json({ error: "not_found" }, 404);
    values.push(limit, offset);
    const result = await db.prepare(statement).bind(...values).all();
    return json({ items: result?.results || [], page: { limit, offset, returned: (result?.results || []).length } });
  }

  async function adminDashboard(context) {
    const auth = await authorize(context.request);
    if (auth.response) return auth.response;
    return json({ ok: true, role: auth.admin.role, summary: await dashboard() });
  }
  async function adminCollection(context) {
    const auth = await authorize(context.request);
    if (auth.response) return auth.response;
    return collection(context);
  }

  async function adminItemUpdate({ request, body, params }) {
    const auth = await authorize(request, true);
    if (auth.response) return auth.response;
    const [kind, targetId, action] = params;
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 10 || reason.length > 500) {
      return json({ error: "reason_required", minimumLength: 10, maximumLength: 500 }, 400);
    }
    const now = clock().toISOString();
    const auditId = cryptoImpl.randomUUID();
    let update, audit, actionName, before, after;

    if (kind === "businesses" && action === "review") {
      if (!["moderator", "super_admin"].includes(auth.admin.role)) {
        return json({ error: "admin_permission_denied" }, 403);
      }
      const next = body?.status;
      if (!["approved", "rejected", "suspended"].includes(next)) {
        return json({ error: "invalid_business_status" }, 400);
      }
      before = await db.prepare("SELECT id, status FROM kh_businesses WHERE id = ? LIMIT 1")
        .bind(targetId).first();
      if (!before) return json({ error: "business_not_found" }, 404);
      const allowed = (before.status === "pending" && ["approved", "rejected"].includes(next)) ||
        (before.status === "approved" && next === "suspended") ||
        (before.status === "suspended" && next === "approved");
      if (!allowed) return json({ error: "business_status_conflict" }, 409);
      update = db.prepare(
        "UPDATE kh_businesses SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, updated_at = ? " +
        "WHERE id = ? AND status = ?"
      ).bind(next, auth.session.user_id, now, reason, now, targetId, before.status);
      actionName = "business_" + before.status + "_to_" + next;
      after = { status: next };
      audit = db.prepare(
        "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at) " +
        "SELECT ?, ?, ?, 'business', ?, ?, ?, ? WHERE changes() = 1"
      ).bind(auditId, auth.session.user_id, actionName, targetId, reason,
        JSON.stringify({ before: { status: before.status }, after }), now);
    } else if (kind === "reports" && action === "status") {
      if (!["moderator", "super_admin"].includes(auth.admin.role)) {
        return json({ error: "admin_permission_denied" }, 403);
      }
      const next = body?.status;
      if (!["under_review", "resolved", "rejected", "open"].includes(next)) {
        return json({ error: "invalid_report_status" }, 400);
      }
      before = await db.prepare("SELECT id, status FROM kh_reports WHERE id = ? LIMIT 1")
        .bind(targetId).first();
      if (!before) return json({ error: "report_not_found" }, 404);
      const allowed = (before.status === "open" && ["under_review", "rejected"].includes(next)) ||
        (before.status === "under_review" && ["resolved", "rejected", "open"].includes(next));
      if (!allowed) return json({ error: "report_status_conflict" }, 409);
      if (before.status === "under_review" && next === "open" && auth.admin.role !== "super_admin") {
        return json({ error: "admin_permission_denied" }, 403);
      }
      update = db.prepare(
        "UPDATE kh_reports SET status = ?, resolution_note = ?, resolved_at = ? " +
        "WHERE id = ? AND status = ?"
      ).bind(next, ["resolved", "rejected"].includes(next) ? reason : null,
        ["resolved", "rejected"].includes(next) ? now : null, targetId, before.status);
      actionName = "report_" + before.status + "_to_" + next;
      after = { status: next };
      audit = db.prepare(
        "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at) " +
        "SELECT ?, ?, ?, 'report', ?, ?, ?, ? WHERE changes() = 1"
      ).bind(auditId, auth.session.user_id, actionName, targetId, reason,
        JSON.stringify({ before: { status: before.status }, after }), now);
    } else if (kind === "bookings" && action === "status") {
      if (auth.admin.role !== "super_admin") {
        return json({ error: "admin_permission_denied" }, 403);
      }
      const next = body?.status;
      if (!["confirmed", "cancelled", "rejected", "completed"].includes(next)) {
        return json({ error: "invalid_booking_status" }, 400);
      }
      const service = await db.prepare(
        "SELECT id, status FROM kh_service_bookings WHERE id = ? LIMIT 1"
      ).bind(targetId).first();
      const lodging = service ? null : await db.prepare(
        "SELECT id, status, hold_expires_at FROM kh_lodging_bookings WHERE id = ? LIMIT 1"
      ).bind(targetId).first();
      before = service || lodging;
      if (!before) return json({ error: "booking_not_found" }, 404);
      const allowed = (before.status === "pending" && ["confirmed", "cancelled", "rejected"].includes(next)) ||
        (before.status === "confirmed" && ["cancelled", "completed"].includes(next));
      if (!allowed) return json({ error: "booking_status_conflict" }, 409);
      if (lodging && next === "confirmed" &&
          (!before.hold_expires_at || before.hold_expires_at <= now)) {
        return json({ error: "lodging_hold_expired" }, 409);
      }
      const bookingType = service ? "service" : "lodging";
      const table = service ? "kh_service_bookings" : "kh_lodging_bookings";
      update = db.prepare(
        "UPDATE " + table + " SET status = ?, updated_at = ? WHERE id = ? AND status = ?"
      ).bind(next, now, targetId, before.status);
      actionName = bookingType + "_booking_" + before.status + "_to_" + next;
      after = { status: next, bookingType };
      audit = db.prepare(
        "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at) " +
        "SELECT ?, ?, ?, 'booking', ?, ?, ?, ? WHERE changes() = 1"
      ).bind(auditId, auth.session.user_id, actionName, targetId, reason,
        JSON.stringify({ before: { status: before.status, bookingType }, after }), now);
    } else if (kind === "admins" && action === "role") {
      if (auth.admin.role !== "super_admin") {
        return json({ error: "admin_permission_denied" }, 403);
      }
      const nextRole = body?.role;
      const nextActive = body?.is_active === undefined ? null : body.is_active;
      if (nextRole !== undefined && !["super_admin", "moderator", "support"].includes(nextRole)) {
        return json({ error: "invalid_admin_role" }, 400);
      }
      if (nextActive !== null && typeof nextActive !== "boolean" && nextActive !== 0 && nextActive !== 1) {
        return json({ error: "invalid_admin_active_flag" }, 400);
      }
      before = await db.prepare(
        "SELECT a.user_id, a.role, a.is_active, u.status AS user_status FROM kh_admins a " +
        "JOIN kh_users u ON u.id = a.user_id WHERE a.user_id = ? LIMIT 1"
      ).bind(targetId).first();
      if (!before) return json({ error: "admin_not_found" }, 404);
      if (before.user_status !== "active") return json({ error: "admin_user_inactive" }, 409);
      const finalRole = nextRole === undefined ? before.role : nextRole;
      const finalActive = nextActive === null ? before.is_active : Number(nextActive);
      if (finalRole === before.role && finalActive === before.is_active) {
        return json({ error: "admin_no_change" }, 400);
      }
      update = db.prepare(
        "UPDATE kh_admins SET role = ?, is_active = ? WHERE user_id = ? AND role = ? AND is_active = ? " +
        "AND (role <> 'super_admin' OR is_active <> 1 OR (? = 'super_admin' AND ? = 1) OR " +
        "(SELECT COUNT(*) FROM kh_admins WHERE role = 'super_admin' AND is_active = 1) > 1)"
      ).bind(finalRole, finalActive, targetId, before.role, before.is_active, finalRole, finalActive);
      actionName = "admin_access_updated";
      after = { role: finalRole, is_active: finalActive };
      audit = db.prepare(
        "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json, created_at) " +
        "SELECT ?, ?, ?, 'admin', ?, ?, ?, ? WHERE changes() = 1"
      ).bind(auditId, auth.session.user_id, actionName, targetId, reason,
        JSON.stringify({ before: { role: before.role, is_active: before.is_active }, after }), now);
    } else {
      return json({ error: "admin_operation_not_implemented" }, 501);
    }

    try {
      const results = await db.batch([update, audit]);
      if (changed(results?.[0]) !== 1 || changed(results?.[1]) !== 1) {
        return json({ error: "admin_update_conflict" }, 409);
      }
    } catch {
      return json({ error: "admin_update_failed" }, 409);
    }
    return json({ ok: true, targetType: kind === "businesses" ? "business" : kind === "reports" ? "report" : kind === "admins" ? "admin" : "booking",
      targetId, ...(kind === "admins" ? { role: after.role, is_active: after.is_active } : { status: after.status }), auditId });
  }

  return {
    admin_dashboard: adminDashboard,
    admin_collection: adminCollection,
    admin_item_update: adminItemUpdate
  };
}
