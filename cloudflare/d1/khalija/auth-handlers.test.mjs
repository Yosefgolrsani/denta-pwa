import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaAuthHandlers, normalizeIranPhone } from "./auth-handlers.js";

const SECRET = "khalija-test-secret-that-is-at-least-32-bytes";
const fixedNow = () => new Date("2026-12-12T08:00:00.000Z");

class FakeD1 {
  constructor() {
    this.challenge = null;
    this.user = { id: "user-1", phone: "+989121234567", display_name: "Test", status: "active" };
    this.session = null;
  }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("COUNT(*)")) return { n: 0 };
        if (sql.includes("FROM kh_otp_challenges WHERE id =")) return db.challenge;
        if (sql.includes("FROM kh_users WHERE phone =")) return db.user;
        if (sql.includes("FROM kh_sessions s JOIN kh_users")) return null;
        return null;
      },
      async run() {
        const a = this.args;
        if (sql.startsWith("INSERT INTO kh_otp_challenges")) {
          db.challenge = {
            id: a[0], phone: a[1], purpose: a[2], code_hash: a[3],
            attempts: 0, max_attempts: 5, expires_at: a[4], consumed_at: null
          };
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET consumed_at = ?") && db.challenge && db.challenge.id === a[1]) {
          if (db.challenge.consumed_at) return { meta: { changes: 0 } };
          db.challenge.consumed_at = a[0];
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET attempts = attempts + 1") && db.challenge) {
          db.challenge.attempts++;
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE kh_users")) return { meta: { changes: 1 } };
        if (sql.startsWith("INSERT INTO kh_sessions")) {
          db.session = { id: a[0], user_id: a[1], token_hash: a[2], csrf_token_hash: a[3], expires_at: a[4] };
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 1 } };
      }
    };
  }
}

function makeRequest(path, body, headers = {}) {
  return new Request("https://khalija.test" + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://khalija.test", ...headers },
    body: JSON.stringify(body)
  });
}

test("Iranian mobile numbers normalize to E.164 and invalid numbers are rejected", () => {
  assert.equal(normalizeIranPhone("09121234567"), "+989121234567");
  assert.equal(normalizeIranPhone("989121234567"), "+989121234567");
  assert.equal(normalizeIranPhone("00989121234567"), "+989121234567");
  assert.equal(normalizeIranPhone("+989121234567"), "+989121234567");
  assert.equal(normalizeIranPhone("02112345678"), null);
});

test("auth handlers fail closed when no isolated database is injected", async () => {
  const handlers = createKhalijaAuthHandlers({ env: { KHALIJA_OTP_HMAC_SECRET: SECRET } });
  const response = await handlers.auth_otp_request({
    request: makeRequest("/api/khalija/auth/otp/request", { phone: "09121234567", purpose: "login" }),
    body: { phone: "09121234567", purpose: "login" }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "auth_unavailable");
});

test("OTP request stores only a keyed hash and sends code through injected adapter", async () => {
  const db = new FakeD1();
  let delivered;
  const handlers = createKhalijaAuthHandlers({
    db, env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async value => { delivered = value; }, clock: fixedNow
  });
  const body = { phone: "09121234567", purpose: "login" };
  const response = await handlers.auth_otp_request({
    request: makeRequest("/api/khalija/auth/otp/request", body, { "cf-connecting-ip": "203.0.113.8" }),
    body
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.ok, true);
  assert.equal(result.expiresIn, 300);
  assert.equal(delivered.phone, "+989121234567");
  assert.match(delivered.code, /^\d{6}$/);
  assert.equal(db.challenge.code_hash.length, 64);
  assert.equal(JSON.stringify(result).includes(delivered.code), false);
});

test("valid OTP creates one secure session and cannot be replayed", async () => {
  const db = new FakeD1();
  let delivered;
  const handlers = createKhalijaAuthHandlers({
    db, env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async value => { delivered = value; }, clock: fixedNow
  });
  const requestBody = { phone: "09121234567", purpose: "login" };
  const requestResponse = await handlers.auth_otp_request({
    request: makeRequest("/api/khalija/auth/otp/request", requestBody),
    body: requestBody
  });
  const challengeId = (await requestResponse.json()).challengeId;
  const verifyBody = { phone: "09121234567", purpose: "login", challengeId, code: delivered.code };
  const verifyRequest = makeRequest("/api/khalija/auth/otp/verify", verifyBody);
  const verified = await handlers.auth_otp_verify({ request: verifyRequest, body: verifyBody });
  const result = await verified.json();
  assert.equal(verified.status, 200);
  assert.equal(result.ok, true);
  assert.match(verified.headers.get("set-cookie"), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(result.csrfToken.length, 43);
  assert.equal(db.session.user_id, "user-1");

  const replay = await handlers.auth_otp_verify({ request: verifyRequest, body: verifyBody });
  assert.equal(replay.status, 400);
});

test("wrong OTP increments bounded attempt counter", async () => {
  const db = new FakeD1();
  let delivered;
  const handlers = createKhalijaAuthHandlers({
    db, env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async value => { delivered = value; }, clock: fixedNow
  });
  const body = { phone: "09121234567", purpose: "login" };
  const requested = await handlers.auth_otp_request({
    request: makeRequest("/api/khalija/auth/otp/request", body), body
  });
  const challengeId = (await requested.json()).challengeId;
  const wrongBody = { ...body, challengeId, code: delivered.code === "000000" ? "000001" : "000000" };
  const response = await handlers.auth_otp_verify({
    request: makeRequest("/api/khalija/auth/otp/verify", wrongBody), body: wrongBody
  });
  assert.equal(response.status, 400);
  assert.equal(db.challenge.attempts, 1);
});
