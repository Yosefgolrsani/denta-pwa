// KHALIJA ONLY: authenticated business registration on a dedicated D1 database.
import { readSessionCookie, sha256Hex, verifyCsrfToken } from "./auth-crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});

const cleanText = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

export function createKhalijaBusinessHandlers({ db, cryptoImpl = globalThis.crypto, clock = () => new Date() } = {}) {
  const ready = () => Boolean(db && typeof db.prepare === "function" &&
    typeof db.batch === "function" && cryptoImpl?.subtle);

  async function createBusiness({ request, body }) {
    if (!ready()) return json({ error: "business_registration_unavailable" }, 503);

    const title = cleanText(body?.title, 100);
    const categorySlug = cleanText(body?.categorySlug, 80);
    const province = cleanText(body?.province, 60);
    const city = cleanText(body?.city, 80);
    const address = cleanText(body?.address, 240);
    const description = cleanText(body?.description, 500);
    const ownerName = cleanText(body?.ownerName, 100);

    if (!title || !categorySlug || !province || !city || !ownerName ||
        title.length < 2 || ownerName.length < 2 ||
        !/^[a-z0-9-]{2,80}$/.test(categorySlug)) {
      return json({ error: "invalid_business_details" }, 400);
    }

    const sessionToken = readSessionCookie(request);
    if (!sessionToken) return json({ error: "authentication_required" }, 401);
    const tokenHash = await sha256Hex(sessionToken, cryptoImpl);
    const now = clock();
    const nowIso = now.toISOString();
    const session = await db.prepare(
      "SELECT s.id, s.user_id, s.csrf_token_hash, u.phone, u.status " +
      "FROM kh_sessions s JOIN kh_users u ON u.id = s.user_id " +
      "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
    ).bind(tokenHash, nowIso).first();
    if (!session || session.status !== "active") return json({ error: "authentication_required" }, 401);

    const csrf = request.headers.get("x-khalija-csrf") || "";
    if (!await verifyCsrfToken(csrf, session.csrf_token_hash, cryptoImpl)) {
      return json({ error: "csrf_failed" }, 403);
    }

    const category = await db.prepare(
      "SELECT id FROM kh_categories WHERE slug = ? AND is_active = 1 LIMIT 1"
    ).bind(categorySlug).first();
    if (!category) return json({ error: "category_unavailable" }, 400);

    const existing = await db.prepare(
      "SELECT id FROM kh_businesses WHERE owner_user_id = ? LIMIT 1"
    ).bind(session.user_id).first();
    if (existing) return json({ error: "business_already_registered" }, 409);

    const businessId = cryptoImpl.randomUUID();
    try {
      await db.batch([
        db.prepare("UPDATE kh_users SET display_name = ?, updated_at = ? WHERE id = ?")
          .bind(ownerName, nowIso, session.user_id),
        db.prepare(
          "INSERT INTO kh_businesses " +
          "(id, owner_user_id, category_id, title, description, phone_public, province, city, address, status) " +
          "VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'pending')"
        ).bind(businessId, session.user_id, category.id, title, description, province, city, address),
        db.prepare(
          "INSERT INTO kh_business_members (business_id, user_id, role, invited_by) VALUES (?, ?, 'manager', ?)"
        ).bind(businessId, session.user_id, session.user_id)
      ]);
    } catch {
      // The unique owner index is the final guard against parallel duplicate submissions.
      return json({ error: "business_registration_conflict" }, 409);
    }

    return json({
      ok: true,
      business: { id: businessId, title, status: "pending" },
      message: "درخواست کسب‌وکار برای بررسی مدیر خالی‌جا ثبت شد."
    }, 201);
  }

  return { business_create: createBusiness };
}
