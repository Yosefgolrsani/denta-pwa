import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { sha256Hex } from "./auth-crypto.js";

const sessionToken = "A".repeat(43);
const csrfToken = "B".repeat(43);
const fixedNow = () => new Date("2026-12-12T10:00:00.000Z");

class FakeD1 {
  constructor({ session = true, category = true, existing = null } = {}) {
    this.sessionEnabled = session;
    this.categoryEnabled = category;
    this.existing = existing;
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
          if (!db.sessionEnabled) return null;
          return {
            id: "session-1", user_id: "user-1",
            csrf_token_hash: await sha256Hex(csrfToken),
            phone: "+989121234567", status: "active"
          };
        }
        if (sql.includes("FROM kh_categories")) {
          return db.categoryEnabled ? { id: "category-1" } : null;
        }
        if (sql.includes("FROM kh_businesses WHERE owner_user_id")) return db.existing;
        return null;
      }
    };
  }
  async batch(statements) {
    this.batchStatements = statements.map(statement => ({ sql: statement.sql, args: statement.args }));
    return [];
  }
}

function makeRequest(body, { cookie = true, csrf = csrfToken } = {}) {
  const headers = {
    origin: "https://khalija.test",
    "content-type": "application/json",
    "x-khalija-csrf": csrf
  };
  if (cookie) headers.cookie = "__Host-khalija_session=" + sessionToken;
  return new Request("https://khalija.test/api/khalija/businesses", {
    method: "POST", headers, body: JSON.stringify(body)
  });
}

const validBody = {
  title: "سالن آزمایشی",
  categorySlug: "beauty",
  province: "تهران",
  city: "اندیشه",
  address: "فاز یک",
  description: "توضیحات کوتاه",
  ownerName: "مدیر آزمایشی"
};

test("business registration requires an authenticated Khalija session", async () => {
  const db = new FakeD1({ session: false });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody, { cookie: false }), body: validBody });
  assert.equal(response.status, 401);
});

test("business registration requires a valid CSRF token", async () => {
  const db = new FakeD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody, { csrf: "C".repeat(43) }), body: validBody });
  assert.equal(response.status, 403);
  assert.equal(db.batchStatements.length, 0);
});

test("business registration rejects inactive or unknown categories", async () => {
  const db = new FakeD1({ category: false });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "category_unavailable");
});

test("business registration enforces one business per owner", async () => {
  const db = new FakeD1({ existing: { id: "existing-business" } });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "business_already_registered");
  assert.equal(db.batchStatements.length, 0);
});

test("valid business registration atomically creates a pending business and manager membership", async () => {
  const db = new FakeD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.ok, true);
  assert.equal(result.business.status, "pending");
  assert.equal(db.batchStatements.length, 3);
  assert.match(db.batchStatements[1].sql, /INSERT INTO kh_businesses/);
  assert.match(db.batchStatements[2].sql, /'manager'/);
  assert.equal(db.batchStatements[1].args[1], "user-1");
});


test("manager service creation checks CSRF, validates fields, and writes to the owned business", async () => {
  const db = new FakeD1();
  const statements = [];
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const stmt = originalPrepare(sql);
    const baseRun = stmt.run;
    stmt.run = async () => { statements.push({ sql, args: stmt.args }); return baseRun ? baseRun() : { success: true }; };
    return stmt;
  };
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const context = {
    request: makeRequest({ title: "کوتاهی مو", durationMinutes: 60, priceToman: 40000 }),
    body: { title: "کوتاهی مو", durationMinutes: 60, priceToman: 40000 },
    params: ["business-1", "services"]
  };
  // Replace the membership lookup with an authorized owner result.
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    const stmt = prepare(sql);
    const first = stmt.first;
    stmt.first = async () => sql.includes("FROM kh_businesses b") ?
      { id: "business-1", owner_user_id: "user-1", status: "pending", role: null } : first();
    return stmt;
  };
  const response = await handlers.business_collection_create(context);
  assert.equal(response.status, 201);
  assert.match(statements[0].sql, /INSERT INTO kh_services/);
  assert.equal(statements[0].args[1], "business-1");
  assert.equal(statements[0].args[2], "کوتاهی مو");
});

test("availability creation requires an active service belonging to the same business", async () => {
  const db = new FakeD1();
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const stmt = originalPrepare(sql);
    const first = stmt.first;
    stmt.first = async () => {
      if (sql.includes("FROM kh_businesses b")) return { id: "business-1", owner_user_id: "user-1", status: "approved", role: null };
      if (sql.includes("FROM kh_services")) return null;
      return first();
    };
    return stmt;
  };
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_collection_create({
    request: makeRequest({ serviceId: "foreign-service", startsAt: "2026-12-13T10:00:00Z", endsAt: "2026-12-13T11:00:00Z", capacity: 2 }),
    body: { serviceId: "foreign-service", startsAt: "2026-12-13T10:00:00Z", endsAt: "2026-12-13T11:00:00Z", capacity: 2 },
    params: ["business-1", "availability"]
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "service_not_available");
});

test("availability creation rejects past times and invalid capacity", async () => {
  const db = new FakeD1();
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const stmt = originalPrepare(sql);
    const first = stmt.first;
    stmt.first = async () => sql.includes("FROM kh_businesses b")
      ? { id: "business-1", owner_user_id: "user-1", status: "approved", role: null }
      : first();
    return stmt;
  };
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_collection_create({
    request: makeRequest({}),
    body: { serviceId: "service-1", startsAt: "2026-12-11T10:00:00Z", endsAt: "2026-12-11T11:00:00Z", capacity: 0 },
    params: ["business-1", "availability"]
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_availability_details");
});
