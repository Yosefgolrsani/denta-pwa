import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaAdminHandlers } from "./admin-handlers.js";
import { createSessionCookie, createSessionMaterial } from "./auth-crypto.js";

class AdminD1 {
  constructor({ role = "super_admin", active = 1 } = {}) {
    this.role = role;
    this.active = active;
    this.lastSql = "";
    this.lastArgs = [];
  }
  async batch(statements) { return statements.map(() => ({ meta: { changes: 1 } })); }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        db.lastSql = sql;
        db.lastArgs = this.args;
        if (sql.includes("FROM kh_sessions s JOIN kh_users")) {
          return { id: "session-1", user_id: "user-1", csrf_token_hash: "x", expires_at: "2099-01-01T00:00:00.000Z", user_status: "active" };
        }
        if (sql.includes("FROM kh_admins")) return { role: db.role, is_active: db.active };
        if (sql.includes("FROM kh_businesses")) return { total: 12, pending: 2, approved: 8, rejected: 1, suspended: 1 };
        if (sql.includes("FROM kh_service_bookings")) return { total: 5, pending: 2 };
        if (sql.includes("FROM kh_lodging_bookings")) return { total: 3, pending: 1 };
        if (sql.includes("FROM kh_availability")) return { total: 7 };
        if (sql.includes("FROM kh_reports")) return { total: 4 };
        return {};
      },
      async all() {
        db.lastSql = sql;
        db.lastArgs = this.args;
        return { results: [{ id: "item-1", title: "نمونه", status: "pending" }] };
      }
    };
  }
}

async function requestWithSession(path, role = "super_admin", active = 1) {
  const db = new AdminD1({ role, active });
  const material = await createSessionMaterial();
  // The test adapter returns a valid active session for the opaque cookie token.
  const handlers = createKhalijaAdminHandlers({ db });
  const request = new Request("https://khalija.test" + path, {
    headers: { cookie: createSessionCookie(material.sessionToken) }
  });
  return { db, handlers, request };
}

test("Khalija admin endpoints deny requests without a session cookie", async () => {
  const handlers = createKhalijaAdminHandlers({ db: new AdminD1() });
  const response = await handlers.admin_dashboard({
    request: new Request("https://khalija.test/api/khalija/admin/dashboard")
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "authentication_required");
});

test("Khalija admin endpoints deny users who are not active platform admins", async () => {
  const { handlers, request } = await requestWithSession("/api/khalija/admin/dashboard", "support", 0);
  const response = await handlers.admin_dashboard({ request });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "admin_access_denied");
});

test("active support admins can read a bounded business page", async () => {
  const { db, handlers, request } = await requestWithSession("/api/khalija/admin/businesses?limit=500&offset=-4", "support");
  const response = await handlers.admin_collection({
    request,
    url: new URL(request.url),
    params: ["businesses"]
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.items.length, 1);
  assert.deepEqual(body.page, { limit: 100, offset: 0, returned: 1 });
  assert.match(db.lastSql, /FROM kh_businesses/);
  assert.doesNotMatch(db.lastSql, /customer_phone|license_number|license_document_key/);
});

test("dashboard summary combines service and lodging counts after server-side authorization", async () => {
  const { handlers, request } = await requestWithSession("/api/khalija/admin/dashboard");
  const response = await handlers.admin_dashboard({ request });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.role, "super_admin");
  assert.equal(body.summary.businesses.total, 12);
  assert.equal(body.summary.bookings.total, 8);
  assert.equal(body.summary.bookings.pending, 3);
  assert.equal(body.summary.openFutureCapacities, 7);
  assert.equal(body.summary.reportsAwaitingReview, 4);
});

test("composed Khalija D1 API dispatches admin dashboard through the isolated router", async () => {
  const { createKhalijaAuthApi } = await import("./auth-api.js");
  const db = new AdminD1({ role: "moderator", active: 1 });
  const material = await createSessionMaterial();
  const api = createKhalijaAuthApi({ db });
  const response = await api(new Request("https://khalija.test/api/khalija/admin/dashboard", {
    headers: { cookie: createSessionCookie(material.sessionToken) }
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.role, "moderator");
  assert.equal(body.summary.bookings.total, 8);
});


test("active support admins can read the privacy-limited admin directory", async () => {
  const { db, handlers, request } = await requestWithSession("/api/khalija/admin/admins?limit=20", "support");
  const response = await handlers.admin_collection({
    request, url: new URL(request.url), params: ["admins"]
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.items.length, 1);
  assert.match(db.lastSql, /FROM kh_admins a JOIN kh_users u/);
  assert.match(db.lastSql, /display_name/);
  assert.doesNotMatch(db.lastSql, /phone|email|password_hash/);
});

test("composed D1 API routes the admin directory through authenticated handler", async () => {
  const { createKhalijaAuthApi } = await import("./auth-api.js");
  const db = new AdminD1({ role: "support", active: 1 });
  const material = await createSessionMaterial();
  const api = createKhalijaAuthApi({ db });
  const response = await api(new Request("https://khalija.test/api/khalija/admin/admins", {
    headers: { cookie: createSessionCookie(material.sessionToken) }
  }));
  assert.equal(response.status, 200);
  assert.match(db.lastSql, /FROM kh_admins a JOIN kh_users u/);
});
