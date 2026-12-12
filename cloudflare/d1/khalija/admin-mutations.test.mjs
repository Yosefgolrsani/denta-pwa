import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaAdminHandlers } from "./admin-handlers.js";
import { createSessionCookie, createSessionMaterial } from "./auth-crypto.js";

class MutationD1 {
  constructor({ role = "moderator", businessStatus = "pending", reportStatus = "open", serviceBookingStatus = "pending", lodgingBooking = null, failBatch = false, updateChanges = 1, targetAdmin = { user_id: "admin-2", role: "moderator", is_active: 1, user_status: "active" } } = {}) {
    this.role = role;
    this.businessStatus = businessStatus;
    this.reportStatus = reportStatus;
    this.serviceBookingStatus = serviceBookingStatus;
    this.lodgingBooking = lodgingBooking;
    this.failBatch = failBatch;
    this.updateChanges = updateChanges;
    this.targetAdmin = targetAdmin;
    this.csrfHash = "";
    this.batchStatements = [];
  }
  prepare(sql) {
    const db = this;
    return {
      sql,
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("FROM kh_sessions s JOIN kh_users")) {
          return { id: "s1", user_id: "admin-1", csrf_token_hash: db.csrfHash, user_status: "active" };
        }
        if (sql.includes("FROM kh_admins a JOIN kh_users")) return db.targetAdmin;
        if (sql.includes("FROM kh_admins")) return { role: db.role, is_active: 1 };
        if (sql.includes("SELECT id, status FROM kh_businesses")) {
          return db.businessStatus ? { id: this.args[0], status: db.businessStatus } : null;
        }
        if (sql.includes("SELECT id, status FROM kh_service_bookings")) return db.serviceBookingStatus ? { id: this.args[0], status: db.serviceBookingStatus } : null;
        if (sql.includes("SELECT id, status, hold_expires_at FROM kh_lodging_bookings")) return db.lodgingBooking;
        if (sql.includes("SELECT id, status FROM kh_reports")) {
          return db.reportStatus ? { id: this.args[0], status: db.reportStatus } : null;
        }
        return null;
      },
      async all() { return { results: [] }; }
    };
  }
  async batch(statements) {
    this.batchStatements = statements;
    if (this.failBatch) throw new Error("simulated atomic batch failure");
    return [
      { meta: { changes: this.updateChanges } },
      { meta: { changes: this.updateChanges === 1 ? 1 : 0 } }
    ];
  }
}

async function setup(options = {}, { csrf = true } = {}) {
  const db = new MutationD1(options);
  const material = await createSessionMaterial();
  db.csrfHash = material.csrfTokenHash;
  const handlers = createKhalijaAdminHandlers({ db });
  const headers = { cookie: createSessionCookie(material.sessionToken) };
  if (csrf) headers["x-khalija-csrf"] = material.csrfToken;
  const request = new Request("https://khalija.test/api/khalija/admin/businesses/b1/review", {
    method: "PATCH", headers
  });
  return { db, handlers, request };
}

test("moderator can approve a pending business with CSRF and a reason; mutation and audit are batched", async () => {
  const { db, handlers, request } = await setup();
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "مدارک کسب‌وکار بررسی و تأیید شد." }
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "approved");
  assert.equal(db.batchStatements.length, 2);
  assert.match(db.batchStatements[0].sql, /UPDATE kh_businesses/);
  assert.match(db.batchStatements[1].sql, /INSERT INTO kh_admin_audit_logs/);
});

test("a stale conditional update creates no audit row", async () => {
  const { db, handlers, request } = await setup({ updateChanges: 0 });
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "مدارک کسب‌وکار بررسی و تأیید شد." }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "admin_update_conflict");
  assert.match(db.batchStatements[1].sql, /WHERE changes\(\) = 1/);
});

test("support role cannot mutate a business", async () => {
  const { handlers, request } = await setup({ role: "support" });
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "مدارک کسب‌وکار بررسی شد." }
  });
  assert.equal(response.status, 403);
});

test("admin write requires a valid CSRF token", async () => {
  const { handlers, request } = await setup({}, { csrf: false });
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "مدارک کسب‌وکار بررسی شد." }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "csrf_failed");
});

test("admin write rejects missing reason and does not execute a batch", async () => {
  const { db, handlers, request } = await setup();
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "   " }
  });
  assert.equal(response.status, 400);
  assert.equal(db.batchStatements.length, 0);
});

test("business status transition rejects a stale or terminal state", async () => {
  const { handlers, request } = await setup({ businessStatus: "rejected" });
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "درخواست نیازمند بازبینی مجدد است." }
  });
  assert.equal(response.status, 409);
});

test("audit and business mutation failure never returns success", async () => {
  const { handlers, request } = await setup({ failBatch: true });
  const response = await handlers.admin_item_update({
    request, params: ["businesses", "b1", "review"],
    body: { status: "approved", reason: "مدارک کسب‌وکار بررسی شد." }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "admin_update_failed");
});

test("moderator can move an open report into review with an audit record", async () => {
  const { db, handlers, request } = await setup();
  const response = await handlers.admin_item_update({
    request, params: ["reports", "r1", "status"],
    body: { status: "under_review", reason: "شکایت برای بررسی کارشناسی ارجاع شد." }
  });
  assert.equal(response.status, 200);
  assert.match(db.batchStatements[0].sql, /UPDATE kh_reports/);
  assert.match(db.batchStatements[1].sql, /INSERT INTO kh_admin_audit_logs/);
});


test("only super admin can change a service booking and the audit row is atomic", async () => {
  const { db, handlers, request } = await setup({ role: "super_admin" });
  const response = await handlers.admin_item_update({
    request, params: ["bookings", "booking-1", "status"],
    body: { status: "confirmed", reason: "رزرو پس از بررسی شرایط ظرفیت تأیید شد." }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "confirmed");
  assert.match(db.batchStatements[0].sql, /UPDATE kh_service_bookings/);
  assert.match(db.batchStatements[1].sql, /INSERT INTO kh_admin_audit_logs/);
});

test("moderator cannot change booking status", async () => {
  const { handlers, request } = await setup({ role: "moderator" });
  const response = await handlers.admin_item_update({
    request, params: ["bookings", "booking-1", "status"],
    body: { status: "confirmed", reason: "رزرو پس از بررسی شرایط ظرفیت تأیید شد." }
  });
  assert.equal(response.status, 403);
});

test("admin cannot complete a pending booking directly", async () => {
  const { handlers, request } = await setup({ role: "super_admin", serviceBookingStatus: "pending" });
  const response = await handlers.admin_item_update({
    request, params: ["bookings", "booking-1", "status"],
    body: { status: "completed", reason: "درخواست تغییر وضعیت پس از بررسی ثبت شد." }
  });
  assert.equal(response.status, 409);
});

test("expired lodging hold cannot be confirmed", async () => {
  const { handlers, request } = await setup({
    role: "super_admin",
    serviceBookingStatus: null,
    lodgingBooking: { id: "booking-2", status: "pending", hold_expires_at: "2000-01-01T00:00:00.000Z" }
  });
  const response = await handlers.admin_item_update({
    request, params: ["bookings", "booking-2", "status"],
    body: { status: "confirmed", reason: "رزرو اقامتگاه پس از بررسی درخواست شد." }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "lodging_hold_expired");
});


test("only super admin can change an admin role", async () => {
  const { db, handlers, request } = await setup({ role: "moderator" });
  const response = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"],
    body: { role: "support", reason: "سطح دسترسی متناسب با مسئولیت جدید تنظیم شد." }
  });
  assert.equal(response.status, 403);
  assert.equal(db.batchStatements.length, 0);
});

test("super admin changes role with an atomic audit record and last-admin guard", async () => {
  const { db, handlers, request } = await setup({ role: "super_admin" });
  const response = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"],
    body: { role: "support", reason: "سطح دسترسی متناسب با مسئولیت جدید تنظیم شد." }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).targetType, "admin");
  assert.equal(db.batchStatements.length, 2);
  assert.match(db.batchStatements[0].sql, /UPDATE kh_admins SET role = \?, is_active = \?/);
  assert.ok(db.batchStatements[0].sql.includes("SELECT COUNT(*) FROM kh_admins") && db.batchStatements[0].sql.includes("role = 'super_admin' AND is_active = 1"));
  assert.match(db.batchStatements[1].sql, /INSERT INTO kh_admin_audit_logs/);
  assert.match(db.batchStatements[1].sql, /WHERE changes\(\) = 1/);
});

test("admin role update rejects invalid roles, invalid active flags, and short reasons", async () => {
  const cases = [
    { role: "owner", reason: "تغییر سطح دسترسی مدیر" },
    { is_active: "false", reason: "تغییر وضعیت دسترسی مدیر" },
    { role: "support", reason: "کوتاه" }
  ];
  for (const body of cases) {
    const { db, handlers, request } = await setup({ role: "super_admin" });
    const response = await handlers.admin_item_update({
      request, params: ["admins", "admin-2", "role"], body
    });
    assert.equal(response.status, 400);
    assert.equal(db.batchStatements.length, 0);
  }
});

test("inactive user cannot be assigned an admin role", async () => {
  const { db, handlers, request } = await setup({
    role: "super_admin",
    targetAdmin: { user_id: "admin-2", role: "support", is_active: 1, user_status: "suspended" }
  });
  const response = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"],
    body: { role: "moderator", reason: "سطح دسترسی متناسب با مسئولیت جدید تنظیم شد." }
  });
  assert.equal(response.status, 409);
  assert.equal(db.batchStatements.length, 0);
});

test("last active super admin is protected by the conditional update", async () => {
  const { db, handlers, request } = await setup({
    role: "super_admin",
    targetAdmin: { user_id: "admin-2", role: "super_admin", is_active: 1, user_status: "active" },
    updateChanges: 0
  });
  const response = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"],
    body: { role: "moderator", reason: "تغییر سطح دسترسی پس از بررسی مسئولیت انجام شد." }
  });
  assert.equal(response.status, 409);
  assert.match(db.batchStatements[1].sql, /WHERE changes\(\) = 1/);
});

test("super admin role change requires CSRF and audit reason", async () => {
  const noCsrf = await setup({ role: "super_admin" }, { csrf: false });
  const denied = await noCsrf.handlers.admin_item_update({
    request: noCsrf.request, params: ["admins", "admin-2", "role"],
    body: { role: "support", reason: "سطح دسترسی متناسب با مسئولیت جدید تنظیم شد." }
  });
  assert.equal(denied.status, 403);
  const { db, handlers, request } = await setup({ role: "super_admin" });
  const invalid = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"], body: { role: "support" }
  });
  assert.equal(invalid.status, 400);
  assert.equal(db.batchStatements.length, 0);
});


test("one of two active super admins can be downgraded while the last-admin guard remains in SQL", async () => {
  const { db, handlers, request } = await setup({
    role: "super_admin",
    targetAdmin: { user_id: "admin-2", role: "super_admin", is_active: 1, user_status: "active" },
    updateChanges: 1
  });
  const response = await handlers.admin_item_update({
    request, params: ["admins", "admin-2", "role"],
    body: { role: "moderator", reason: "تقسیم مسئولیت مدیران پس از تأیید مدیر ارشد انجام شد." }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).role, "moderator");
  assert.equal(db.batchStatements.length, 2);
  assert.ok(db.batchStatements[0].sql.includes("SELECT COUNT(*) FROM kh_admins") && db.batchStatements[0].sql.includes("role = 'super_admin' AND is_active = 1"));
  assert.ok(db.batchStatements[1].sql.includes("WHERE changes() = 1"));
});
