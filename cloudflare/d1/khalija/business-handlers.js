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

  async function authorizeManager(request, businessId, requireCsrf = true, allowStaff = false) {
    if (!ready()) return { error: json({ error: "database_unavailable" }, 503) };
    const token = readSessionCookie(request);
    if (!token) return { error: json({ error: "authentication_required" }, 401) };
    const tokenHash = await sha256Hex(token, cryptoImpl);
    const nowIso = clock().toISOString();
    const session = await db.prepare(
      "SELECT s.user_id, s.csrf_token_hash, u.status FROM kh_sessions s " +
      "JOIN kh_users u ON u.id = s.user_id WHERE s.token_hash = ? " +
      "AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
    ).bind(tokenHash, nowIso).first();
    if (!session || session.status !== "active") return { error: json({ error: "authentication_required" }, 401) };
    if (requireCsrf) {
      const csrf = request.headers.get("x-khalija-csrf") || "";
      if (!await verifyCsrfToken(csrf, session.csrf_token_hash, cryptoImpl)) {
        return { error: json({ error: "csrf_failed" }, 403) };
      }
    }
    const membership = await db.prepare(
      "SELECT b.id, b.owner_user_id, b.status, m.role FROM kh_businesses b " +
      "LEFT JOIN kh_business_members m ON m.business_id = b.id AND m.user_id = ? " +
      "WHERE b.id = ? LIMIT 1"
    ).bind(session.user_id, businessId).first();
    if (!membership || (membership.owner_user_id !== session.user_id && membership.role !== "manager" && !(allowStaff && membership.role === "staff"))) {
      return { error: json({ error: "business_access_denied" }, 403) };
    }
    return { session, business: membership };
  }

  const parseDate = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };

  async function getBusinessProfile({ request, params }) {
    const [businessId] = params;
    const auth = await authorizeManager(request, businessId, false, true);
    if (auth.error) return auth.error;
    const profile = await db.prepare(
      "SELECT b.id, b.title, b.description, b.phone_public, b.province, b.city, b.address, " +
      "b.latitude, b.longitude, b.status, b.verification_status, u.display_name AS owner_name, " +
      "c.slug AS category_slug " +
      "FROM kh_businesses b JOIN kh_users u ON u.id = b.owner_user_id " +
      "LEFT JOIN kh_categories c ON c.id = b.category_id WHERE b.id = ? LIMIT 1"
    ).bind(businessId).first();
    if (!profile) return json({ error: "business_not_found" }, 404);
    const isStaff = auth.business.owner_user_id !== auth.session.user_id && auth.business.role === "staff";
    if (isStaff) delete profile.owner_name;
    return json({ business: { ...profile, memberRole: isStaff ? "staff" : (auth.business.owner_user_id === auth.session.user_id ? "owner" : (auth.business.role || "manager")) } });
  }

  async function getBusinessCollection({ request, params }) {
    const [businessId, collection] = params;
    const auth = await authorizeManager(request, businessId, false, true);
    if (auth.error) return auth.error;
    if (collection === "members") {
      const memberRole = auth.business.owner_user_id === auth.session.user_id ? "owner" : auth.business.role;
      if (memberRole !== "owner" && memberRole !== "manager") {
        return json({ error: "owner_or_manager_required" }, 403);
      }
      const result = await db.prepare(
        "SELECT m.user_id, u.phone, u.display_name, CASE WHEN m.user_id = b.owner_user_id THEN 'owner' ELSE m.role END AS role, m.created_at " +
        "FROM kh_business_members m JOIN kh_users u ON u.id = m.user_id JOIN kh_businesses b ON b.id = m.business_id " +
        "WHERE m.business_id = ? ORDER BY m.created_at ASC LIMIT 50"
      ).bind(businessId).all();
      const pending = await db.prepare(
        "SELECT id, phone, role, created_at, expires_at FROM kh_business_invites WHERE business_id = ? " +
        "AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 50"
      ).bind(businessId, clock().toISOString()).all();
      return json({ items: result.results || [], invitations: pending.results || [], memberRole });
    }
    if (collection === "services") {
      const result = await db.prepare(
        "SELECT id, title, description, duration_minutes, price_toman, is_active, created_at, updated_at " +
        "FROM kh_services WHERE business_id = ? ORDER BY created_at DESC LIMIT 200"
      ).bind(businessId).all();
      return json({ items: result.results || [] });
    }
    if (collection === "lodging-units") {
      const result = await db.prepare(
        "SELECT id, title, unit_type, capacity_guests, quantity, price_per_night_toman, " +
        "province, city, address, latitude, longitude, is_active, created_at " +
        "FROM kh_lodging_units WHERE business_id = ? ORDER BY created_at DESC LIMIT 200"
      ).bind(businessId).all();
      return json({ items: result.results || [] });
    }
    if (collection === "availability") {
      const result = await db.prepare(
        "SELECT a.id, a.service_id, s.title AS service_title, a.starts_at, a.ends_at, " +
        "a.capacity, a.reserved_count, a.status, a.created_at " +
        "FROM kh_availability a JOIN kh_services s ON s.id = a.service_id " +
        "WHERE a.business_id = ? ORDER BY a.starts_at DESC LIMIT 300"
      ).bind(businessId).all();
      return json({ items: result.results || [] });
    }
    return json({ error: "collection_not_supported_yet" }, 501);
  }

  async function createBusinessMember({ request, body, params }) {
    const [businessId, collection] = params;
    if (collection !== "members") return json({ error: "collection_not_supported_yet" }, 501);
    const auth = await authorizeManager(request, businessId, true);
    if (auth.error) return auth.error;
    const actorRole = auth.business.owner_user_id === auth.session.user_id ? "owner" : auth.business.role;
    const phone = cleanText(body?.phone, 20).replace(/[\s()-]/g, "");
    const role = body?.role === undefined ? "staff" : body.role;

    if (body?.action === "invite") {
      if (!/^\+989\d{9}$/.test(phone) || !["staff", "manager"].includes(role)) return json({ error: "invalid_invite_details" }, 400);
      if (role === "manager" && actorRole !== "owner") return json({ error: "owner_only_role_change" }, 403);
      const account = await db.prepare("SELECT id FROM kh_users WHERE phone = ? AND status = 'active' AND phone_verified_at IS NOT NULL LIMIT 1").bind(phone).first();
      if (account && (account.id === auth.session.user_id || account.id === auth.business.owner_user_id)) return json({ error: "cannot_invite_business_owner" }, 409);
      if (account) {
        const member = await db.prepare("SELECT user_id FROM kh_business_members WHERE business_id = ? AND user_id = ? LIMIT 1").bind(businessId, account.id).first();
        if (member) return json({ error: "member_already_exists" }, 409);
      }
      const count = await db.prepare("SELECT COUNT(*) AS total FROM kh_business_members WHERE business_id = ?").bind(businessId).first();
      const pendingCount = await db.prepare("SELECT COUNT(*) AS total FROM kh_business_invites WHERE business_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?").bind(businessId, clock().toISOString()).first();
      if (Number(count?.total || 0) + Number(pendingCount?.total || 0) >= 20) return json({ error: "business_member_limit_reached" }, 409);
      const duplicate = await db.prepare("SELECT id FROM kh_business_invites WHERE business_id = ? AND phone = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? LIMIT 1").bind(businessId, phone, clock().toISOString()).first();
      if (duplicate) return json({ error: "invite_already_pending" }, 409);
      const raw = new Uint8Array(32); cryptoImpl.getRandomValues(raw);
      const inviteToken = Array.from(raw, byte => byte.toString(16).padStart(2, "0")).join("");
      const tokenHash = await sha256Hex(inviteToken, cryptoImpl);
      const inviteId = cryptoImpl.randomUUID();
      const expiresAt = new Date(clock().getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const reason = cleanText(body?.reason, 300);
      try {
        await db.batch([
          db.prepare("UPDATE kh_business_invites SET revoked_at = ? WHERE business_id = ? AND phone = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= ?").bind(clock().toISOString(), businessId, phone, clock().toISOString()),
          db.prepare("INSERT INTO kh_business_invites (id, business_id, phone, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(inviteId, businessId, phone, role, tokenHash, auth.session.user_id, expiresAt),
          db.prepare("INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) VALUES (?, ?, 'business_member_invited', 'business_invite', ?, ?, ?)").bind(cryptoImpl.randomUUID(), auth.session.user_id, inviteId, reason.length >= 5 ? reason : "دعوت عضو کسب‌وکار", JSON.stringify({ businessId, role }))
        ]);
      } catch { return json({ error: "invite_create_conflict" }, 409); }
      return json({ invite: { id: inviteId, phone, role, expiresAt }, inviteToken, delivery: "manual_link_only" }, 201);
    }
    if (!/^\+989\d{9}$/.test(phone) || !["staff", "manager"].includes(role)) {
      return json({ error: "invalid_member_details" }, 400);
    }
    if (role === "manager" && actorRole !== "owner") return json({ error: "owner_only_role_change" }, 403);
    const target = await db.prepare(
      "SELECT id, phone, display_name FROM kh_users WHERE phone = ? AND status = 'active' AND phone_verified_at IS NOT NULL LIMIT 1"
    ).bind(phone).first();
    if (!target) return json({ error: "verified_account_not_found" }, 404);
    if (target.id === auth.session.user_id || target.id === auth.business.owner_user_id) {
      return json({ error: "cannot_add_business_owner" }, 409);
    }
    const count = await db.prepare(
      "SELECT COUNT(*) AS total FROM kh_business_members WHERE business_id = ?"
    ).bind(businessId).first();
    if (Number(count?.total || 0) >= 20) return json({ error: "business_member_limit_reached" }, 409);
    const existing = await db.prepare(
      "SELECT role FROM kh_business_members WHERE business_id = ? AND user_id = ? LIMIT 1"
    ).bind(businessId, target.id).first();
    if (existing) return json({ error: "member_already_exists" }, 409);
    const auditId = cryptoImpl.randomUUID();
    try {
      await db.batch([
        db.prepare("INSERT INTO kh_business_members (business_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)")
          .bind(businessId, target.id, role, auth.session.user_id),
        db.prepare(
          "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) " +
          "VALUES (?, ?, 'business_member_added', 'business_member', ?, ?, ?)"
        ).bind(auditId, auth.session.user_id, target.id, "افزودن عضو کسب‌وکار", JSON.stringify({ businessId, role }))
      ]);
    } catch {
      return json({ error: "member_add_conflict" }, 409);
    }
    return json({ member: { userId: target.id, phone: target.phone, displayName: target.display_name || "", role } }, 201);
  }

  async function createService({ request, body, params }) {
    const [businessId, collection] = params;
    if (collection !== "services") return json({ error: "collection_not_supported_yet" }, 501);
    const auth = await authorizeManager(request, businessId, true);
    if (auth.error) return auth.error;
    const title = cleanText(body?.title, 100);
    const description = cleanText(body?.description, 500);
    const duration = Number(body?.durationMinutes);
    const price = body?.priceToman === null || body?.priceToman === "" || body?.priceToman === undefined
      ? null : Number(body.priceToman);
    if (title.length < 2 || !Number.isInteger(duration) || duration < 5 || duration > 1440 ||
        (price !== null && (!Number.isSafeInteger(price) || price < 0))) {
      return json({ error: "invalid_service_details" }, 400);
    }
    const id = cryptoImpl.randomUUID();
    await db.prepare(
      "INSERT INTO kh_services (id, business_id, title, description, duration_minutes, price_toman) " +
      "VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(id, businessId, title, description, duration, price).run();
    return json({ item: { id, title, description, durationMinutes: duration, priceToman: price, isActive: true } }, 201);
  }

  async function createAvailability({ request, body, params }) {
    const [businessId, collection] = params;
    if (collection !== "availability") return json({ error: "collection_not_supported_yet" }, 501);
    const auth = await authorizeManager(request, businessId, true);
    if (auth.error) return auth.error;
    const serviceId = cleanText(body?.serviceId, 80);
    const startsAt = parseDate(body?.startsAt);
    const endsAt = parseDate(body?.endsAt);
    const capacity = Number(body?.capacity ?? 1);
    if (!serviceId || !startsAt || !endsAt || Date.parse(startsAt) <= clock().getTime() ||
        Date.parse(endsAt) <= Date.parse(startsAt) || !Number.isInteger(capacity) || capacity < 1 || capacity > 1000) {
      return json({ error: "invalid_availability_details" }, 400);
    }
    const service = await db.prepare(
      "SELECT id FROM kh_services WHERE id = ? AND business_id = ? AND is_active = 1 LIMIT 1"
    ).bind(serviceId, businessId).first();
    if (!service) return json({ error: "service_not_available" }, 400);
    const id = cryptoImpl.randomUUID();
    await db.prepare(
      "INSERT INTO kh_availability (id, business_id, service_id, starts_at, ends_at, capacity, created_by) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, businessId, serviceId, startsAt, endsAt, capacity, auth.session.user_id).run();
    return json({ item: { id, serviceId, startsAt, endsAt, capacity, reservedCount: 0, status: "open" } }, 201);
  }


  const lodgingTypes = new Set(["room", "suite", "apartment", "villa", "cabin", "hostel"]);
  function lodgingFields(body) {
    const title = cleanText(body?.title, 100);
    const unitType = cleanText(body?.unitType ?? "room", 24);
    const capacityGuests = Number(body?.capacityGuests ?? 1);
    const quantity = Number(body?.quantity ?? 1);
    const price = body?.pricePerNightToman === undefined || body?.pricePerNightToman === null || body?.pricePerNightToman === ""
      ? null : Number(body.pricePerNightToman);
    const province = cleanText(body?.province, 60);
    const city = cleanText(body?.city, 80);
    const address = cleanText(body?.address, 240);
    const latitude = body?.latitude === undefined || body?.latitude === null || body?.latitude === "" ? null : Number(body.latitude);
    const longitude = body?.longitude === undefined || body?.longitude === null || body?.longitude === "" ? null : Number(body.longitude);
    if (title.length < 2 || !lodgingTypes.has(unitType) ||
        !Number.isInteger(capacityGuests) || capacityGuests < 1 || capacityGuests > 100 ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 ||
        (price !== null && (!Number.isSafeInteger(price) || price < 0)) ||
        ((latitude === null) !== (longitude === null)) ||
        (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
          !Number.isFinite(longitude) || longitude < -180 || longitude > 180))) return null;
    return { title, unitType, capacityGuests, quantity, price, province, city, address, latitude, longitude };
  }

  async function createLodgingUnit({ request, body, businessId }) {
    const auth = await authorizeManager(request, businessId, true);
    if (auth.error) return auth.error;
    const fields = lodgingFields(body);
    if (!fields) return json({ error: "invalid_lodging_unit_details" }, 400);
    const id = cryptoImpl.randomUUID();
    await db.prepare(
      "INSERT INTO kh_lodging_units (id, business_id, title, unit_type, capacity_guests, quantity, " +
      "price_per_night_toman, province, city, address, latitude, longitude) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, businessId, fields.title, fields.unitType, fields.capacityGuests, fields.quantity,
      fields.price, fields.province, fields.city, fields.address, fields.latitude, fields.longitude).run();
    return json({ item: { id, ...fields, isActive: true } }, 201);
  }

  async function updateBusinessItem({ request, body, params }) {
    const [businessId, collection, itemId] = params;
    const auth = await authorizeManager(request, businessId, true);
    if (auth.error) return auth.error;
    if (collection === "members") {
      const actorRole = auth.business.owner_user_id === auth.session.user_id ? "owner" : auth.business.role;
      if (body?.action === "revoke_invite") {
        const invite = await db.prepare("SELECT id, role FROM kh_business_invites WHERE business_id = ? AND id = ? AND accepted_at IS NULL AND revoked_at IS NULL LIMIT 1").bind(businessId, itemId).first();
        if (!invite) return json({ error: "invite_not_found" }, 404);
        if (actorRole !== "owner" && invite.role !== "staff") return json({ error: "owner_only_invite_management" }, 403);
        const reason = cleanText(body?.reason, 300);
        if (reason.length < 5) return json({ error: "change_reason_required" }, 400);
        await db.batch([
          db.prepare("UPDATE kh_business_invites SET revoked_at = ? WHERE id = ? AND business_id = ? AND accepted_at IS NULL AND revoked_at IS NULL").bind(clock().toISOString(), itemId, businessId),
          db.prepare("INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) VALUES (?, ?, 'business_invite_revoked', 'business_invite', ?, ?, ?)").bind(cryptoImpl.randomUUID(), auth.session.user_id, itemId, reason, JSON.stringify({ businessId }))
        ]);
        return json({ ok: true, revoked: true });
      }
      const target = await db.prepare(
        "SELECT m.user_id, m.role FROM kh_business_members m WHERE m.business_id = ? AND m.user_id = ? LIMIT 1"
      ).bind(businessId, itemId).first();
      if (!target) return json({ error: "member_not_found" }, 404);
      if (itemId === auth.business.owner_user_id || itemId === auth.session.user_id) {
        return json({ error: "cannot_change_owner_or_self" }, 409);
      }
      const reason = cleanText(body?.reason, 300);
      if (reason.length < 5) return json({ error: "change_reason_required" }, 400);
      if (body?.action === "revoke") {
        if (actorRole !== "owner" && target.role !== "staff") return json({ error: "owner_only_member_management" }, 403);
        await db.batch([
          db.prepare("DELETE FROM kh_business_members WHERE business_id = ? AND user_id = ?").bind(businessId, itemId),
          db.prepare(
            "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) " +
            "VALUES (?, ?, 'business_member_revoked', 'business_member', ?, ?, ?)"
          ).bind(cryptoImpl.randomUUID(), auth.session.user_id, itemId, reason, JSON.stringify({ businessId, previousRole: target.role }))
        ]);
        return json({ ok: true, revoked: true });
      }
      if (body?.action === "role" && ["staff", "manager"].includes(body?.role)) {
        if (actorRole !== "owner") return json({ error: "owner_only_member_management" }, 403);
        await db.batch([
          db.prepare("UPDATE kh_business_members SET role = ? WHERE business_id = ? AND user_id = ?").bind(body.role, businessId, itemId),
          db.prepare(
            "INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) " +
            "VALUES (?, ?, 'business_member_role_changed', 'business_member', ?, ?, ?)"
          ).bind(cryptoImpl.randomUUID(), auth.session.user_id, itemId, reason, JSON.stringify({ businessId, from: target.role, to: body.role }))
        ]);
        return json({ ok: true, role: body.role });
      }
      return json({ error: "invalid_member_action" }, 400);
    }
    if (collection === "services") {
      const title = body?.title === undefined ? undefined : cleanText(body.title, 100);
      const duration = body?.durationMinutes === undefined ? undefined : Number(body.durationMinutes);
      const price = body?.priceToman === undefined ? undefined : (body.priceToman === null || body.priceToman === "" ? null : Number(body.priceToman));
      const active = body?.isActive === undefined ? undefined : body.isActive;
      if ((title !== undefined && title.length < 2) ||
          (duration !== undefined && (!Number.isInteger(duration) || duration < 5 || duration > 1440)) ||
          (price !== undefined && price !== null && (!Number.isSafeInteger(price) || price < 0)) ||
          (active !== undefined && typeof active !== "boolean")) return json({ error: "invalid_service_details" }, 400);
      const current = await db.prepare("SELECT id FROM kh_services WHERE id = ? AND business_id = ?").bind(itemId, businessId).first();
      if (!current) return json({ error: "service_not_found" }, 404);
      await db.prepare(
        "UPDATE kh_services SET title = COALESCE(?, title), duration_minutes = COALESCE(?, duration_minutes), " +
        "price_toman = CASE WHEN ? = 1 THEN ? ELSE price_toman END, is_active = COALESCE(?, is_active), " +
        "updated_at = ? WHERE id = ? AND business_id = ?"
      ).bind(title ?? null, duration ?? null, body?.priceToman !== undefined ? 1 : 0, price ?? null,
        active === undefined ? null : (active ? 1 : 0), clock().toISOString(), itemId, businessId).run();
      return json({ ok: true });
    }

    if (collection === "lodging-units") {
      const current = await db.prepare(
        "SELECT id, quantity FROM kh_lodging_units WHERE id = ? AND business_id = ? LIMIT 1"
      ).bind(itemId, businessId).first();
      if (!current) return json({ error: "lodging_unit_not_found" }, 404);
      const sets = [];
      const values = [];
      const add = (column, value) => { sets.push(column + " = ?"); values.push(value); };
      if (body?.title !== undefined) {
        const title = cleanText(body.title, 100);
        if (title.length < 2) return json({ error: "invalid_lodging_unit_details" }, 400);
        add("title", title);
      }
      if (body?.unitType !== undefined) {
        const unitType = cleanText(body.unitType, 24);
        if (!lodgingTypes.has(unitType)) return json({ error: "invalid_lodging_unit_details" }, 400);
        add("unit_type", unitType);
      }
      for (const [key, column, min, max] of [
        ["capacityGuests", "capacity_guests", 1, 100], ["quantity", "quantity", 1, 1000]
      ]) if (body?.[key] !== undefined) {
        const value = Number(body[key]);
        if (!Number.isInteger(value) || value < min || value > max) return json({ error: "invalid_lodging_unit_details" }, 400);
        if (key === "quantity" && value < current.quantity) {
          const used = await db.prepare(
            "SELECT COALESCE(SUM(units_count), 0) AS used FROM kh_lodging_bookings " +
            "WHERE unit_id = ? AND (status = 'confirmed' OR " +
            "(status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at > ?))"
          ).bind(itemId, clock().toISOString()).first();
          if (value < Number(used?.used || 0)) return json({ error: "quantity_below_reserved_inventory" }, 409);
        }
        add(column, value);
      }
      if (body?.pricePerNightToman !== undefined) {
        const value = body.pricePerNightToman === null || body.pricePerNightToman === "" ? null : Number(body.pricePerNightToman);
        if (value !== null && (!Number.isSafeInteger(value) || value < 0)) return json({ error: "invalid_lodging_unit_details" }, 400);
        add("price_per_night_toman", value);
      }
      for (const [key, column, max] of [
        ["province", "province", 60], ["city", "city", 80], ["address", "address", 240]
      ]) if (body?.[key] !== undefined) add(column, cleanText(body[key], max));
      if (body?.latitude !== undefined || body?.longitude !== undefined) {
        const latitude = body?.latitude === undefined ? null : (body.latitude === null || body.latitude === "" ? null : Number(body.latitude));
        const longitude = body?.longitude === undefined ? null : (body.longitude === null || body.longitude === "" ? null : Number(body.longitude));
        if ((latitude === null) !== (longitude === null) ||
            (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
              !Number.isFinite(longitude) || longitude < -180 || longitude > 180))) {
          return json({ error: "invalid_lodging_unit_location" }, 400);
        }
        add("latitude", latitude); add("longitude", longitude);
      }
      if (body?.isActive !== undefined) {
        if (typeof body.isActive !== "boolean") return json({ error: "invalid_lodging_unit_details" }, 400);
        add("is_active", body.isActive ? 1 : 0);
      }
      if (!sets.length) return json({ error: "no_lodging_unit_changes" }, 400);
      values.push(itemId, businessId);
      await db.prepare("UPDATE kh_lodging_units SET " + sets.join(", ") +
        " WHERE id = ? AND business_id = ?").bind(...values).run();
      return json({ ok: true });
    }
    if (collection === "availability") {
      const status = body?.status;
      const capacity = body?.capacity === undefined ? undefined : Number(body.capacity);
      if ((status !== undefined && !["open", "closed", "cancelled"].includes(status)) ||
          (capacity !== undefined && (!Number.isInteger(capacity) || capacity < 1 || capacity > 1000))) {
        return json({ error: "invalid_availability_update" }, 400);
      }
      const current = await db.prepare(
        "SELECT id, reserved_count FROM kh_availability WHERE id = ? AND business_id = ?"
      ).bind(itemId, businessId).first();
      if (!current) return json({ error: "availability_not_found" }, 404);
      if (capacity !== undefined && capacity < current.reserved_count) {
        return json({ error: "capacity_below_reserved_count" }, 409);
      }
      await db.prepare(
        "UPDATE kh_availability SET status = COALESCE(?, status), capacity = COALESCE(?, capacity) " +
        "WHERE id = ? AND business_id = ?"
      ).bind(status ?? null, capacity ?? null, itemId, businessId).run();
      return json({ ok: true });
    }
    return json({ error: "collection_not_supported_yet" }, 501);
  }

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

    const entitlement = await db.prepare(
      "SELECT plan_code, business_limit FROM kh_owner_entitlements " +
      "WHERE owner_user_id = ? AND plan_code = 'vip' " +
      "AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1"
    ).bind(session.user_id, nowIso, nowIso).first();
    const planCode = entitlement ? "vip" : "free";
    const businessLimit = entitlement ? Number(entitlement.business_limit) : 1;
    const currentCount = await db.prepare(
      "SELECT COUNT(*) AS total FROM kh_businesses WHERE owner_user_id = ?"
    ).bind(session.user_id).first();
    const businessCount = Number(currentCount?.total || 0);
    if (!Number.isInteger(businessLimit) || businessLimit < 0 ||
        (businessLimit > 0 && businessCount >= businessLimit)) {
      return json({
        error: "business_limit_reached",
        plan: planCode,
        current: businessCount,
        limit: businessLimit
      }, 409);
    }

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
    } catch (error) {
      // The database trigger is the final guard against concurrent registrations exceeding the plan.
      if (String(error?.message || "").includes("BUSINESS_LIMIT_REACHED")) {
        return json({ error: "business_limit_reached", plan: planCode, limit: businessLimit }, 409);
      }
      return json({ error: "business_registration_conflict" }, 409);
    }

    return json({
      ok: true,
      business: { id: businessId, title, status: "pending" },
      message: "درخواست کسب‌وکار برای بررسی مدیر خالی‌جا ثبت شد."
    }, 201);
  }


  async function acceptBusinessInvite({ request, body }) {
    if (!ready()) return json({ error: "database_unavailable" }, 503);
    const rawToken = cleanText(body?.token, 128);
    if (!/^[a-f0-9]{64}$/.test(rawToken)) return json({ error: "invalid_invite_token" }, 400);
    const sessionToken = readSessionCookie(request);
    if (!sessionToken) return json({ error: "authentication_required" }, 401);
    const sessionHash = await sha256Hex(sessionToken, cryptoImpl);
    const now = clock().toISOString();
    const session = await db.prepare(
      "SELECT s.user_id, s.csrf_token_hash, u.phone, u.phone_verified_at, u.status FROM kh_sessions s " +
      "JOIN kh_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
    ).bind(sessionHash, now).first();
    if (!session || session.status !== "active") return json({ error: "authentication_required" }, 401);
    if (!session.phone || !session.phone_verified_at) return json({ error: "verified_phone_required" }, 403);
    const csrf = request.headers.get("x-khalija-csrf") || "";
    if (!await verifyCsrfToken(csrf, session.csrf_token_hash, cryptoImpl)) return json({ error: "csrf_failed" }, 403);
    const tokenHash = await sha256Hex(rawToken, cryptoImpl);
    const invite = await db.prepare(
      "SELECT id, business_id, phone, role FROM kh_business_invites WHERE token_hash = ? " +
      "AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? LIMIT 1"
    ).bind(tokenHash, now).first();
    if (!invite) return json({ error: "invite_invalid_or_expired" }, 404);
    if (invite.phone !== session.phone) return json({ error: "invite_phone_mismatch" }, 403);
    const current = await db.prepare("SELECT user_id FROM kh_business_members WHERE business_id = ? AND user_id = ? LIMIT 1").bind(invite.business_id, session.user_id).first();
    if (current) return json({ error: "member_already_exists" }, 409);
    const count = await db.prepare("SELECT COUNT(*) AS total FROM kh_business_members WHERE business_id = ?").bind(invite.business_id).first();
    if (Number(count?.total || 0) >= 20) return json({ error: "business_member_limit_reached" }, 409);
    try {
      const results = await db.batch([
        db.prepare("UPDATE kh_business_invites SET accepted_at = ?, accepted_by = ? WHERE id = ? AND token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?").bind(now, session.user_id, invite.id, tokenHash, now),
        db.prepare("INSERT INTO kh_business_members (business_id, user_id, role, invited_by) SELECT ?, ?, ?, invited_by FROM kh_business_invites WHERE id = ? AND accepted_at = ? AND accepted_by = ?").bind(invite.business_id, session.user_id, invite.role, invite.id, now, session.user_id),
        db.prepare("INSERT INTO kh_admin_audit_logs (id, actor_user_id, action, target_type, target_id, reason, metadata_json) SELECT ?, ?, 'business_invite_accepted', 'business_invite', ?, ?, ? WHERE EXISTS (SELECT 1 FROM kh_business_members WHERE business_id = ? AND user_id = ?)").bind(cryptoImpl.randomUUID(), session.user_id, invite.id, "پذیرش دعوت عضویت", JSON.stringify({ businessId: invite.business_id, role: invite.role }), invite.business_id, session.user_id)
      ]);
      if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1) {
        return json({ error: "invite_accept_conflict" }, 409);
      }
    } catch { return json({ error: "invite_accept_conflict" }, 409); }
    return json({ ok: true, businessId: invite.business_id, role: invite.role });
  }

  return {
    member_invite_accept: acceptBusinessInvite,
    business_create: createBusiness,
    business_get: getBusinessProfile,
    business_collection_get: getBusinessCollection,
    business_collection_create: async context => context.params[1] === "members"
      ? createBusinessMember(context) : context.params[1] === "services"
        ? createService(context) : context.params[1] === "lodging-units"
          ? createLodgingUnit({ ...context, businessId: context.params[0] }) : createAvailability(context),
    business_item_update: updateBusinessItem
  };
}
