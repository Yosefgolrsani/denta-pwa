// KHALIJA ONLY: cryptographic and cookie primitives for the future D1 auth handlers.
// No OTP delivery, database access, login endpoint, or production Worker integration here.
const encoder = new TextEncoder();
const SESSION_COOKIE = "__Host-khalija_session";
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromHex(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new TypeError("Expected a SHA-256 hex digest.");
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function constantTimeEqualHex(left, right) {
  let a;
  let b;
  try {
    a = fromHex(left);
    b = fromHex(right);
  } catch {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function requireCrypto(cryptoImpl) {
  if (!cryptoImpl?.subtle || typeof cryptoImpl.getRandomValues !== "function") {
    throw new TypeError("A Web Crypto implementation is required.");
  }
  return cryptoImpl;
}

export async function sha256Hex(value, cryptoImpl = globalThis.crypto) {
  const crypto = requireCrypto(cryptoImpl);
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createSessionMaterial(cryptoImpl = globalThis.crypto) {
  const crypto = requireCrypto(cryptoImpl);
  const sessionBytes = crypto.getRandomValues(new Uint8Array(32));
  const csrfBytes = crypto.getRandomValues(new Uint8Array(32));
  const sessionToken = toBase64Url(sessionBytes);
  const csrfToken = toBase64Url(csrfBytes);
  return {
    sessionToken,
    sessionTokenHash: await sha256Hex(sessionToken, crypto),
    csrfToken,
    csrfTokenHash: await sha256Hex(csrfToken, crypto)
  };
}

export async function verifyCsrfToken(token, storedHash, cryptoImpl = globalThis.crypto) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  try {
    const actualHash = await sha256Hex(token, cryptoImpl);
    return constantTimeEqualHex(actualHash, storedHash);
  } catch {
    return false;
  }
}

export function createSessionCookie(token, maxAge = DEFAULT_SESSION_TTL_SECONDS) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new TypeError("Invalid Khalija session token.");
  }
  if (!Number.isSafeInteger(maxAge) || maxAge < 1 || maxAge > DEFAULT_SESSION_TTL_SECONDS) {
    throw new TypeError("Invalid Khalija session lifetime.");
  }
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function readSessionCookie(request) {
  const cookieHeader = request.headers.get("cookie") || "";
  const matches = cookieHeader.split(";").map(part => part.trim())
    .filter(part => part.startsWith(SESSION_COOKIE + "="));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export async function createOtpCodeHash({ challengeId, phone, purpose, code, secret, cryptoImpl = globalThis.crypto }) {
  if (![challengeId, phone, purpose].every(value => typeof value === "string" && value.length > 0)) {
    throw new TypeError("OTP challenge context is incomplete.");
  }
  if (typeof code !== "string" || !/^\d{4,8}$/.test(code)) {
    throw new TypeError("OTP code must contain 4 to 8 digits.");
  }
  if (typeof secret !== "string" || encoder.encode(secret).byteLength < 32) {
    throw new TypeError("OTP HMAC secret must contain at least 32 bytes.");
  }
  const crypto = requireCrypto(cryptoImpl);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const payload = [challengeId, phone, purpose, code].join("\n");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyOtpCode({ challengeId, phone, purpose, code, secret, expectedHash, cryptoImpl = globalThis.crypto }) {
  try {
    const actualHash = await createOtpCodeHash({ challengeId, phone, purpose, code, secret, cryptoImpl });
    return constantTimeEqualHex(actualHash, expectedHash);
  } catch {
    return false;
  }
}

export const KHALIJA_SESSION_COOKIE_NAME = SESSION_COOKIE;
