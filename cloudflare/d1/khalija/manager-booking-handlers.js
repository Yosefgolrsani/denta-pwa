// KHALIJA ONLY: privacy-aware manager booking reads for the isolated D1 API.
import { readSessionCookie, sha256Hex } from "./auth-crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});

export function createKhalijaManagerBookingHandlers({
  db,
  cryptoImpl = globalThis.crypto,
  clock = () => new Date()
} = {}) {
  const ready = () => Boolean(
    db && typeof db.prepare === "function" && cryptoImpl?.subtle
  );

  async function authorizeRead(request, businessId) {
    if (!ready()) return { error: json({ error: "database_unavailable" }, 503) };
    const token = readSessionCookie(request);
    if (!token) return { error: json({ error: "authentication_required" }, 401) };

    const tokenHash = await sha256Hex(token, cryptoImpl);
    const session = await db.prepare(
      "SELECT s.user_id, u.status FROM kh_sessions s " +
      "JOIN kh_users u ON u.id = s.user_id " +
      "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
    ).bind(tokenHash, clock().toISOString()).first();

    if (!session || session.status !== "active") {
      return { error: json({ error: "authentication_required" }, 401) };
    }

    const membership = await db.prepare(
      "SELECT b.id, b.owner_user_id, m.role FROM kh_businesses b " +
      "LEFT JOIN kh_business_members m ON m.business_id = b.id AND m.user_id = ? " +
      "WHERE b.id = ? LIMIT 1"
    ).bind(session.user_id, businessId).first();

    if (!membership ||
        (membership.owner_user_id !== session.user_id &&
         membership.role !== "manager" && membership.role !== "staff")) {
      return { error: json({ error: "business_access_denied" }, 403) };
    }
    return { session, role: membership.owner_user_id === session.user_id
      ? "owner" : membership.role };
  }

  async function getServiceBookings({ request, params }) {
    const [businessId, collection] = params;
    if (collection !== "bookings") return json({ error: "collection_not_supported_yet" }, 501);
    const auth = await authorizeRead(request, businessId);
    if (auth.error) return auth.error;

    const privateFields = auth.role === "staff" ? "" :
      ", b.customer_name, b.customer_phone, b.customer_note";
    const result = await db.prepare(
      "SELECT b.id, b.booking_code, b.availability_id, b.business_id, " +
      "b.quantity, b.status, b.created_at, b.updated_at, " +
      "a.starts_at, a.ends_at, s.title AS service_title" + privateFields +
      " FROM kh_service_bookings b " +
      "JOIN kh_availability a ON a.id = b.availability_id " +
      "JOIN kh_services s ON s.id = a.service_id " +
      "WHERE b.business_id = ? ORDER BY b.created_at DESC LIMIT 300"
    ).bind(businessId).all();

    return json({ items: result.results || [], memberRole: auth.role });
  }

  async function getLodgingBookings({ request, params }) {
    const [businessId, collection] = params;
    if (collection !== "lodging-bookings") return json({ error: "collection_not_supported_yet" }, 501);
    const auth = await authorizeRead(request, businessId);
    if (auth.error) return auth.error;

    const privateFields = auth.role === "staff" ? "" :
      ", b.customer_name, b.customer_phone, b.customer_note";
    const result = await db.prepare(
      "SELECT b.id, b.booking_code, b.unit_id, b.business_id, b.check_in, b.check_out, " +
      "b.guests, b.units_count, b.status, b.hold_expires_at, b.created_at, b.updated_at, " +
      "u.title AS unit_title" + privateFields +
      " FROM kh_lodging_bookings b " +
      "JOIN kh_lodging_units u ON u.id = b.unit_id " +
      "WHERE b.business_id = ? ORDER BY b.created_at DESC LIMIT 300"
    ).bind(businessId).all();

    return json({ items: result.results || [], memberRole: auth.role });
  }

  return {
    business_collection_get_bookings: getServiceBookings,
    "business_collection_get_lodging-bookings": getLodgingBookings
  };
}
