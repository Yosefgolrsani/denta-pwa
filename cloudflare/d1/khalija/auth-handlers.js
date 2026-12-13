// KHALIJA ONLY: injectable OTP/session handlers for a dedicated D1 database.
// SMS delivery is deliberately an injected adapter; no provider credentials or Worker
// bindings are read here. This module is not wired into worker.js or production.
import {
  createOtpCodeHash,
  createSessionMaterial,
  createSessionCookie,
  clearSessionCookie,
  readSessionCookie,
  sha256Hex,
  verifyCsrfToken,
  verifyOtpCode
} from "./auth-crypto.js";

const OTP_TTL_SECONDS = 5 * 60;
const OTP_RESEND_SECONDS = 60;
const OTP_PHONE_HOURLY_LIMIT = 3;
const OTP_IP_HOURLY_LIMIT = 10;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const GENERIC_OTP_MESSAGE = "اگر اطلاعات معتبر باشد، کد ارسال می‌شود.";
const GENERIC_VERIFY_ERROR = "کد یا درخواست معتبر نیست یا اعتبار آن پایان یافته است.";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    }
  });
}

function normalizeIranPhone(value) {
  if (typeof value !== "string") return null;
  let phone = value.replace(/[\s()-]/g, "");
  if (phone.startsWith("0098")) phone = "+" + phone.slice(2);
  if (phone.startsWith("09") && /^09\d{9}$/.test(phone)) phone = "+98" + phone.slice(1);
  if (/^989\d{9}$/.test(phone)) phone = "+" + phone;
  return /^\+989\d{9}$/.test(phone) ? phone : null;
}

function randomOtp(cryptoImpl) {
  const range = 0x1_0000_0000;
  const limit = Math.floor(range / 1_000_000) * 1_000_000;
  let value;
  do {
    value = cryptoImpl.getRandomValues(new Uint32Array(1))[0];
  } while (value >= limit);
  return String(value % 1_000_000).padStart(6, "0");
}

function isoAfter(now, seconds) {
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

function validId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value);
}

async function getSession(request, db, cryptoImpl, now) {
  const token = readSessionCookie(request);
  if (!token) return null;
  const tokenHash = await sha256Hex(token, cryptoImpl);
  const row = await db.prepare(
    "SELECT s.id, s.user_id, s.csrf_token_hash, s.expires_at, u.phone, u.display_name, u.status " +
    "FROM kh_sessions s JOIN kh_users u ON u.id = s.user_id " +
    "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active' LIMIT 1"
  ).bind(tokenHash, now.toISOString()).first();
  return row || null;
}

export function createKhalijaAuthHandlers({
  db,
  sendOtp,
  env = {},
  cryptoImpl = globalThis.crypto,
  clock = () => new Date()
} = {}) {
  const ready = () => Boolean(
    db && typeof db.prepare === "function" &&
    cryptoImpl?.subtle && typeof cryptoImpl.getRandomValues === "function"
  );

  async function otpRequest({ request, body }) {
    if (!ready()) return json({ error: "auth_unavailable" }, 503);
    const phone = normalizeIranPhone(body?.phone);
    const purpose = body?.purpose;
    if (!phone || !["login", "register"].includes(purpose)) {
      return json({ error: "invalid_request" }, 400);
    }
    const secret = env.KHALIJA_OTP_HMAC_SECRET;
    if (typeof secret !== "string" || new TextEncoder().encode(secret).length < 32 ||
        typeof sendOtp !== "function") {
      return json({ error: "auth_unavailable" }, 503);
    }

    const now = clock();
    const nowIso = now.toISOString();
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const ipHash = await sha256Hex(ip + ":" + secret, cryptoImpl);
    const challengeId = cryptoImpl.randomUUID();
    const code = randomOtp(cryptoImpl);
    const codeHash = await createOtpCodeHash({
      challengeId, phone, purpose, code, secret, cryptoImpl
    });
    const expiresAt = isoAfter(now, OTP_TTL_SECONDS);
    // Keep throttling and challenge creation in one conditional INSERT so parallel
    // requests cannot all pass a separate preflight count check.
    const inserted = await db.prepare(
      "INSERT INTO kh_otp_challenges (id, phone, purpose, code_hash, max_attempts, expires_at, request_ip_hash) " +
      "SELECT ?, ?, ?, ?, 5, ?, ? " +
      "WHERE (SELECT COUNT(*) FROM kh_otp_challenges WHERE phone = ? AND created_at > ?) < ? " +
      "AND (SELECT COUNT(*) FROM kh_otp_challenges WHERE phone = ? AND created_at > ?) = 0 " +
      "AND (SELECT COUNT(*) FROM kh_otp_challenges WHERE request_ip_hash = ? AND created_at > ?) < ?"
    ).bind(
      challengeId, phone, purpose, codeHash, expiresAt, ipHash,
      phone, isoAfter(now, -3600), OTP_PHONE_HOURLY_LIMIT,
      phone, isoAfter(now, -OTP_RESEND_SECONDS),
      ipHash, isoAfter(now, -3600), OTP_IP_HOURLY_LIMIT
    ).run();
    if ((inserted?.meta?.changes ?? inserted?.changes ?? 0) !== 1) {
      return json({ ok: true, message: GENERIC_OTP_MESSAGE });
    }

    try {
      await sendOtp({ phone, code, purpose });
    } catch {
      await db.prepare(
        "UPDATE kh_otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL"
      ).bind(nowIso, challengeId).run();
      return json({ error: "otp_delivery_unavailable" }, 503);
    }
    return json({ ok: true, challengeId, expiresIn: OTP_TTL_SECONDS, message: GENERIC_OTP_MESSAGE });
  }

  async function otpVerify({ request, body }) {
    if (!ready()) return json({ error: "auth_unavailable" }, 503);
    const phone = normalizeIranPhone(body?.phone);
    const purpose = body?.purpose;
    const challengeId = body?.challengeId;
    const code = body?.code;
    const secret = env.KHALIJA_OTP_HMAC_SECRET;
    if (!phone || !["login", "register"].includes(purpose) ||
        !validId(challengeId) || typeof code !== "string" || !/^\d{6}$/.test(code) ||
        typeof secret !== "string" || new TextEncoder().encode(secret).length < 32) {
      return json({ error: "invalid_request" }, 400);
    }

    const now = clock();
    const nowIso = now.toISOString();
    const challenge = await db.prepare(
      "SELECT id, phone, purpose, code_hash, attempts, max_attempts, expires_at, consumed_at " +
      "FROM kh_otp_challenges WHERE id = ? AND phone = ? AND purpose = ? LIMIT 1"
    ).bind(challengeId, phone, purpose).first();
    if (!challenge || challenge.consumed_at || challenge.attempts >= challenge.max_attempts ||
        challenge.expires_at <= nowIso) {
      return json({ error: "invalid_or_expired_code", message: GENERIC_VERIFY_ERROR }, 400);
    }

    const valid = await verifyOtpCode({
      challengeId, phone, purpose, code, secret,
      expectedHash: challenge.code_hash, cryptoImpl
    });
    if (!valid) {
      await db.prepare(
        "UPDATE kh_otp_challenges SET attempts = attempts + 1 " +
        "WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts AND expires_at > ?"
      ).bind(challengeId, nowIso).run();
      return json({ error: "invalid_or_expired_code", message: GENERIC_VERIFY_ERROR }, 400);
    }

    const consumed = await db.prepare(
      "UPDATE kh_otp_challenges SET consumed_at = ? " +
      "WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts AND expires_at > ?"
    ).bind(nowIso, challengeId, nowIso).run();
    if ((consumed?.meta?.changes ?? consumed?.changes ?? 0) !== 1) {
      return json({ error: "invalid_or_expired_code", message: GENERIC_VERIFY_ERROR }, 400);
    }

    let user;
    if (purpose === "register") {
      const userId = cryptoImpl.randomUUID();
      try {
        await db.prepare(
          "INSERT INTO kh_users (id, phone, phone_verified_at, status) VALUES (?, ?, ?, 'active')"
        ).bind(userId, phone, nowIso).run();
      } catch {
        return json({ error: "account_already_exists" }, 409);
      }
      user = { id: userId, phone, display_name: "", status: "active" };
    } else {
      user = await db.prepare(
        "SELECT id, phone, display_name, status FROM kh_users WHERE phone = ? LIMIT 1"
      ).bind(phone).first();
      if (!user || user.status !== "active") {
        return json({ error: "invalid_or_expired_code", message: GENERIC_VERIFY_ERROR }, 400);
      }
      await db.prepare(
        "UPDATE kh_users SET phone_verified_at = COALESCE(phone_verified_at, ?), updated_at = ? WHERE id = ?"
      ).bind(nowIso, nowIso, user.id).run();
    }

    const material = await createSessionMaterial(cryptoImpl);
    const sessionId = cryptoImpl.randomUUID();
    await db.prepare(
      "INSERT INTO kh_sessions (id, user_id, token_hash, csrf_token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(sessionId, user.id, material.sessionTokenHash, material.csrfTokenHash,
      isoAfter(now, SESSION_TTL_SECONDS)).run();

    return json({
      ok: true,
      user: { id: user.id, phone: user.phone, displayName: user.display_name || "" },
      csrfToken: material.csrfToken,
      expiresIn: SESSION_TTL_SECONDS
    }, 200, { "set-cookie": createSessionCookie(material.sessionToken, SESSION_TTL_SECONDS) });
  }

  async function authMe({ request }) {
    if (!ready()) return json({ error: "auth_unavailable" }, 503);
    const session = await getSession(request, db, cryptoImpl, clock());
    if (!session) return json({ authenticated: false }, 401);
    // Rotate the readable CSRF value on each authenticated bootstrap so a page
    // refresh can recover it without weakening the HttpOnly session cookie.
    const csrfMaterial = await createSessionMaterial(cryptoImpl);
    await db.prepare(
      "UPDATE kh_sessions SET csrf_token_hash = ?, last_seen_at = ? WHERE id = ? AND revoked_at IS NULL"
    ).bind(csrfMaterial.csrfTokenHash, clock().toISOString(), session.id).run();
    const business = await db.prepare(
      "SELECT b.id, b.title, b.status, m.role " +
      "FROM kh_businesses b LEFT JOIN kh_business_members m " +
      "ON m.business_id = b.id AND m.user_id = ? " +
      "WHERE b.owner_user_id = ? OR m.user_id = ? ORDER BY b.created_at LIMIT 1"
    ).bind(session.user_id, session.user_id, session.user_id).first();
    return json({
      authenticated: true,
      user: { id: session.user_id, phone: session.phone, displayName: session.display_name || "" },
      business: business ? {
        id: business.id,
        title: business.title,
        status: business.status,
        role: business.role || "owner"
      } : null,
      csrfToken: csrfMaterial.csrfToken
    });
  }

  async function authLogout({ request }) {
    if (!ready()) return json({ error: "auth_unavailable" }, 503);
    const now = clock();
    const session = await getSession(request, db, cryptoImpl, now);
    if (!session) return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
    const csrf = request.headers.get("x-khalija-csrf") || "";
    if (!await verifyCsrfToken(csrf, session.csrf_token_hash, cryptoImpl)) {
      return json({ error: "csrf_failed" }, 403);
    }
    await db.prepare(
      "UPDATE kh_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
    ).bind(now.toISOString(), session.id).run();
    return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
  }

  return {
    auth_otp_request: otpRequest,
    auth_otp_verify: otpVerify,
    auth_me: authMe,
    auth_logout: authLogout
  };
}

export { normalizeIranPhone };
