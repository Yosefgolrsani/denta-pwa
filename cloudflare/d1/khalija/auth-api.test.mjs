import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaAuthApi } from "./auth-api.js";

const SECRET = "khalija-test-secret-that-is-at-least-32-bytes";

class RequestD1 {
  constructor() { this.challenge = null; }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() { return null; },
      async run() {
        if (sql.startsWith("INSERT INTO kh_otp_challenges")) {
          db.challenge = { id: this.args[0], phone: this.args[1], code_hash: this.args[3] };
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 1 } };
      }
    };
  }
}

function post(path, body, origin = "https://khalija.test") {
  return new Request("https://khalija.test" + path, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

test("isolated API router dispatches OTP request to injected auth adapter", async () => {
  const db = new RequestD1();
  let sent;
  const api = createKhalijaAuthApi({
    db,
    env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async payload => { sent = payload; }
  });
  const response = await api(post("/api/khalija/auth/otp/request", {
    phone: "09121234567", purpose: "login"
  }));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.ok, true);
  assert.equal(sent.phone, "+989121234567");
  assert.match(sent.code, /^\d{6}$/);
  assert.equal(db.challenge.code_hash.length, 64);
});

test("isolated auth API rejects cross-origin OTP requests before dispatch", async () => {
  let sent = false;
  const api = createKhalijaAuthApi({
    db: new RequestD1(),
    env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async () => { sent = true; }
  });
  const response = await api(post("/api/khalija/auth/otp/request", {
    phone: "09121234567", purpose: "login"
  }, "https://attacker.example"));
  assert.equal(response.status, 403);
  assert.equal(sent, false);
});

test("isolated auth API fails closed when D1 is not injected", async () => {
  const api = createKhalijaAuthApi({
    env: { KHALIJA_OTP_HMAC_SECRET: SECRET },
    sendOtp: async () => { throw new Error("must not send"); }
  });
  const response = await api(post("/api/khalija/auth/otp/request", {
    phone: "09121234567", purpose: "login"
  }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "auth_unavailable");
});
