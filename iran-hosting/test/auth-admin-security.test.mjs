import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createD1SqliteAdapter } from "../src/d1-sqlite-adapter.js";
import { createKhalijaAuthApi } from "../../cloudflare/d1/khalija/auth-api.js";
import { createSessionMaterial, createSessionCookie } from "../../cloudflare/d1/khalija/auth-crypto.js";

async function fixture() {
  const raw = new Database(":memory:");
  raw.pragma("foreign_keys = ON");
  const schema = await readFile(resolve("../cloudflare/d1/khalija/0001_initial_schema.sql"), "utf8");
  raw.exec(schema);
  const db = createD1SqliteAdapter(raw);
  const now = new Date("2099-01-01T00:00:00.000Z");
  const clock = () => now;
  const cryptoImpl = globalThis.crypto;

  async function addUser(id, role = null, active = 1) {
    raw.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run(id, id);
    if (role) raw.prepare("INSERT INTO kh_admins (user_id, role, is_active) VALUES (?, ?, ?)")
      .run(id, role, active);
    const material = await createSessionMaterial(cryptoImpl);
    raw.prepare(
      "INSERT INTO kh_sessions (id, user_id, token_hash, csrf_token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run("session-" + id, id, material.sessionTokenHash, material.csrfTokenHash,
      "2099-01-08T00:00:00.000Z");
    return { cookie: createSessionCookie(material.sessionToken), csrf: material.csrfToken };
  }

  raw.prepare("INSERT INTO kh_users (id, display_name) VALUES ('owner', 'owner')").run();
  raw.prepare("INSERT INTO kh_businesses (id, owner_user_id, category_id, title, status) VALUES ('business-1', 'owner', 'cat-beauty', 'کسب‌وکار آزمایشی', 'pending')").run();
  const api = createKhalijaAuthApi({ db, clock, cryptoImpl });
  return { raw, api, addUser };
}

function request(path, { cookie, csrf, method = "GET", body } = {}) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  if (csrf) headers.set("x-khalija-csrf", csrf);
  if (method !== "GET") {
    headers.set("origin", "https://khalija.test");
    headers.set("content-type", "application/json");
  }
  return new Request("https://khalija.test" + path, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {})
  });
}

test("admin endpoints reject missing, expired, revoked and inactive-admin sessions", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.api(request("/api/khalija/admin/dashboard"))).status, 401);
    const inactive = await f.addUser("inactive", "support", 0);
    assert.equal((await f.api(request("/api/khalija/admin/dashboard", { cookie: inactive.cookie }))).status, 403);
    const expired = await f.addUser("expired", "super_admin");
    f.raw.prepare("UPDATE kh_sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = 'expired'").run();
    assert.equal((await f.api(request("/api/khalija/admin/dashboard", { cookie: expired.cookie }))).status, 401);
    const revoked = await f.addUser("revoked", "super_admin");
    f.raw.prepare("UPDATE kh_sessions SET revoked_at = '2099-01-01T00:00:00.000Z' WHERE user_id = 'revoked'").run();
    assert.equal((await f.api(request("/api/khalija/admin/dashboard", { cookie: revoked.cookie }))).status, 401);
  } finally { f.raw.close(); }
});

test("ordinary users and support admins cannot approve businesses", async () => {
  const f = await fixture();
  try {
    const ordinary = await f.addUser("ordinary");
    const support = await f.addUser("support", "support");
    const path = "/api/khalija/admin/businesses/business-1/review";
    const body = { status: "approved", reason: "بررسی آزمایشی درخواست کسب‌وکار" };
    assert.equal((await f.api(request(path, { cookie: ordinary.cookie, csrf: ordinary.csrf, method: "PATCH", body }))).status, 403);
    assert.equal((await f.api(request(path, { cookie: support.cookie, csrf: support.csrf, method: "PATCH", body }))).status, 403);
    assert.equal(f.raw.prepare("SELECT status FROM kh_businesses WHERE id = 'business-1'").get().status, "pending");
  } finally { f.raw.close(); }
});

test("moderators may review businesses but writes require a valid CSRF token", async () => {
  const f = await fixture();
  try {
    const moderator = await f.addUser("moderator", "moderator");
    const path = "/api/khalija/admin/businesses/business-1/review";
    const body = { status: "approved", reason: "بررسی آزمایشی درخواست کسب‌وکار" };
    const noCsrf = await f.api(request(path, { cookie: moderator.cookie, method: "PATCH", body }));
    assert.equal(noCsrf.status, 403);
    assert.deepEqual(await noCsrf.json(), { error: "csrf_failed" });
    const good = await f.api(request(path, { cookie: moderator.cookie, csrf: moderator.csrf, method: "PATCH", body }));
    assert.equal(good.status, 200);
    assert.equal(f.raw.prepare("SELECT status FROM kh_businesses WHERE id = 'business-1'").get().status, "approved");
    assert.equal(f.raw.prepare("SELECT COUNT(*) AS n FROM kh_admin_audit_logs WHERE target_id = 'business-1'").get().n, 1);
  } finally { f.raw.close(); }
});

test("admin role escalation and self-demotion are limited to super admins and cannot remove the last super admin", async () => {
  const f = await fixture();
  try {
    const moderator = await f.addUser("moderator", "moderator");
    const superAdmin = await f.addUser("root", "super_admin");
    const path = "/api/khalija/admin/admins/moderator/role";
    const promote = { role: "super_admin", reason: "ارتقای آزمایشی سطح دسترسی مدیر" };
    assert.equal((await f.api(request(path, { cookie: moderator.cookie, csrf: moderator.csrf, method: "PATCH", body: promote }))).status, 403);
    const promoted = await f.api(request(path, { cookie: superAdmin.cookie, csrf: superAdmin.csrf, method: "PATCH", body: promote }));
    assert.equal(promoted.status, 200);
    const restoreModerator = await f.api(request(path, {
      cookie: superAdmin.cookie, csrf: superAdmin.csrf, method: "PATCH",
      body: { role: "moderator", reason: "بازگردانی سطح دسترسی آزمایشی" }
    }));
    assert.equal(restoreModerator.status, 200);
    const lastRoot = await f.api(request("/api/khalija/admin/admins/root/role", {
      cookie: superAdmin.cookie, csrf: superAdmin.csrf, method: "PATCH",
      body: { role: "moderator", reason: "آزمایش جلوگیری از حذف مدیر ارشد" }
    }));
    assert.equal(lastRoot.status, 409);
    assert.equal(f.raw.prepare("SELECT role, is_active FROM kh_admins WHERE user_id = 'root'").get().role, "super_admin");
  } finally { f.raw.close(); }
});
