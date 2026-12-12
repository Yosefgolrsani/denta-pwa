import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { sha256Hex } from "./auth-crypto.js";

const token = "A".repeat(43);
const csrf = "B".repeat(43);
const now = () => new Date("2026-12-12T10:00:00.000Z");

class ProfileDb {
  constructor({ membership = "owner" } = {}) { this.membership = membership; }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("FROM kh_sessions s")) return {
          user_id: "user-1", csrf_token_hash: await sha256Hex(csrf), status: "active"
        };
        if (sql.includes("FROM kh_businesses b") && sql.includes("LEFT JOIN kh_business_members")) {
          return { id: "business-1", owner_user_id: db.membership === "owner" ? "user-1" : "other-user",
            status: "approved", role: db.membership === "owner" ? null : db.membership };
        }
        if (sql.includes("FROM kh_businesses b JOIN kh_users")) return {
          id: "business-1", title: "سالن آزمایشی", status: "approved",
          province: "تهران", city: "اندیشه", latitude: null, longitude: null,
          owner_name: "مدیر آزمایشی", category_slug: "beauty"
        };
        return null;
      }
    };
  }
  async batch() { return []; }
}

function request() {
  return new Request("https://khalija.test/api/khalija/businesses/business-1", {
    headers: { cookie: "__Host-khalija_session=" + token }
  });
}

test("business profile is available to its authenticated owner without exposing other businesses", async () => {
  const handlers = createKhalijaBusinessHandlers({ db: new ProfileDb(), clock: now });
  const response = await handlers.business_get({ request: request(), params: ["business-1"] });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.business.id, "business-1");
  assert.equal(result.business.memberRole, "owner");
  assert.equal(Object.hasOwn(result.business, "phone"), false);
  assert.equal(Object.hasOwn(result.business, "phone_public"), true);
});

test("business profile permits read-only staff access", async () => {
  const handlers = createKhalijaBusinessHandlers({ db: new ProfileDb({ membership: "staff" }), clock: now });
  const response = await handlers.business_get({ request: request(), params: ["business-1"] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).business.memberRole, "staff");
});

test("business profile rejects users without membership", async () => {
  const handlers = createKhalijaBusinessHandlers({ db: new ProfileDb({ membership: "none" }), clock: now });
  const response = await handlers.business_get({ request: request(), params: ["business-1"] });
  assert.equal(response.status, 403);
});
