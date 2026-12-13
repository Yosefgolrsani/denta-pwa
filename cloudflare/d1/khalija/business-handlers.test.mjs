import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { sha256Hex } from "./auth-crypto.js";

const sessionToken = "A".repeat(43);
const csrfToken = "B".repeat(43);
const fixedNow = () => new Date("2026-12-12T10:00:00.000Z");

class FakeD1 {
  constructor({ session = true, category = true, businessCount = 0, entitlement = null } = {}) {
    this.sessionEnabled = session;
    this.categoryEnabled = category;
    this.businessCount = businessCount;
    this.entitlement = entitlement;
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
        if (sql.includes("FROM kh_owner_entitlements")) return db.entitlement;
        if (sql.includes("COUNT(*) AS total FROM kh_businesses WHERE owner_user_id")) return { total: db.businessCount };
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

test("free owners are limited to one business", async () => {
  const db = new FakeD1({ businessCount: 1 });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.error, "business_limit_reached");
  assert.equal(result.plan, "free");
  assert.equal(result.limit, 1);
  assert.equal(db.batchStatements.length, 0);
});

test("active VIP owners can register additional businesses within their entitlement", async () => {
  const db = new FakeD1({
    businessCount: 1,
    entitlement: { plan_code: "vip", business_limit: 5 }
  });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  assert.equal(response.status, 201);
  assert.equal(db.batchStatements.length, 3);
});

test("active VIP owners are blocked at their configured business limit", async () => {
  const db = new FakeD1({
    businessCount: 3,
    entitlement: { plan_code: "vip", business_limit: 3 }
  });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_create({ request: makeRequest(validBody), body: validBody });
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.error, "business_limit_reached");
  assert.equal(result.plan, "vip");
  assert.equal(result.limit, 3);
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


class FakeMemberD1 {
  constructor({ actorRole = "manager", target = { id: "user-2", phone: "+989123456789", display_name: "کارمند", phone_verified_at: "2026-12-01T00:00:00Z" }, member = { user_id: "user-2", role: "staff" } } = {}) {
    this.actorRole = actorRole;
    this.target = target;
    this.member = member;
    this.batches = [];
    this.reads = [];
  }
  prepare(sql) {
    const db = this;
    const stmt = {
      sql, args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        db.reads.push({ sql, args: this.args });
        if (sql.includes("FROM kh_sessions s")) return {
          user_id: "manager-1",
          csrf_token_hash: await sha256Hex(csrfToken),
          status: "active"
        };
        if (sql.includes("FROM kh_businesses b")) return {
          id: "business-1", owner_user_id: "owner-1", status: "approved", role: db.actorRole
        };
        if (sql.includes("FROM kh_users WHERE phone")) return db.target;
        if (sql.includes("COUNT(*) AS total FROM kh_business_members")) return { total: 2 };
        if (sql.includes("SELECT role FROM kh_business_members")) return null;
        if (sql.includes("SELECT m.user_id, m.role FROM kh_business_members")) return db.member;
        return null;
      },
      async all() { db.reads.push({ sql, args: this.args }); return { results: [] }; },
      async run() { db.reads.push({ sql, args: this.args }); return { success: true }; }
    };
    return stmt;
  }
  async batch(statements) {
    this.batches.push(statements.map(s => ({ sql: s.sql, args: s.args })));
    return [];
  }
}

test("staff cannot read the business team directory", async () => {
  const db = new FakeMemberD1({ actorRole: "staff" });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.business_collection_get({
    request: makeRequest({}), params: ["business-1", "members"]
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "owner_or_manager_required");
  assert.equal(db.reads.some(x => x.sql.includes("FROM kh_business_members m JOIN")), false);
});

test("manager can add an existing account only when its phone is verified", async () => {
  const db = new FakeMemberD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { phone: "+989123456789", role: "staff" };
  const response = await handlers.business_collection_create({
    request: makeRequest(body), body, params: ["business-1", "members"]
  });
  assert.equal(response.status, 201);
  assert.equal(db.batches.length, 1);
  assert.match(db.batches[0][0].sql, /INSERT INTO kh_business_members/);
  assert.match(db.batches[0][1].sql, /business_member_added/);
});

test("manager creates a seven-day invite without storing or sending a raw SMS token", async () => {
  const db = new FakeMemberD1({ target: null });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { action: "invite", phone: "+989123456789", role: "staff" };
  const response = await handlers.business_collection_create({
    request: makeRequest(body), body, params: ["business-1", "members"]
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.delivery, "manual_link_only");
  assert.match(result.inviteToken, /^[a-f0-9]{64}$/);
  assert.equal(result.invite.expiresAt, "2026-12-19T10:00:00.000Z");
  assert.equal(db.batches.length, 1);
  assert.equal(db.batches[0].length, 3);
  assert.match(db.batches[0][1].sql, /INSERT INTO kh_business_invites/);
  assert.doesNotMatch(db.batches[0][1].sql, /inviteToken/);
});

test("manager cannot invite another manager", async () => {
  const db = new FakeMemberD1({ target: null });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { action: "invite", phone: "+989123456789", role: "manager" };
  const response = await handlers.business_collection_create({
    request: makeRequest(body), body, params: ["business-1", "members"]
  });
  assert.equal(response.status, 403);
  assert.equal(db.batches.length, 0);
});

test("unverified phone accounts cannot be added to a business team", async () => {
  const db = new FakeMemberD1({ target: null });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { phone: "+989123456789", role: "staff" };
  const response = await handlers.business_collection_create({
    request: makeRequest(body), body, params: ["business-1", "members"]
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "verified_account_not_found");
  assert.equal(db.batches.length, 0);
});

test("a manager cannot add another manager or change a member role", async () => {
  const db = new FakeMemberD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const addBody = { phone: "+989123456789", role: "manager" };
  const addResponse = await handlers.business_collection_create({
    request: makeRequest(addBody), body: addBody, params: ["business-1", "members"]
  });
  assert.equal(addResponse.status, 403);
  assert.equal(db.batches.length, 0);

  const roleBody = { action: "role", role: "manager", reason: "تغییر نقش آزمایشی" };
  const roleResponse = await handlers.business_item_update({
    request: makeRequest(roleBody), body: roleBody, params: ["business-1", "members", "user-2"]
  });
  assert.equal(roleResponse.status, 403);
  assert.equal(db.batches.length, 0);
});

test("a manager can revoke staff access and the action is audited", async () => {
  const db = new FakeMemberD1({ member: { user_id: "user-2", role: "staff" } });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { action: "revoke", reason: "پایان همکاری کارمند" };
  const response = await handlers.business_item_update({
    request: makeRequest(body), body, params: ["business-1", "members", "user-2"]
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).revoked, true);
  assert.equal(db.batches.length, 1);
  assert.match(db.batches[0][0].sql, /DELETE FROM kh_business_members/);
  assert.match(db.batches[0][1].sql, /business_member_revoked/);
});

test("a manager cannot revoke another manager", async () => {
  const db = new FakeMemberD1({ member: { user_id: "user-2", role: "manager" } });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const body = { action: "revoke", reason: "پایان همکاری مدیر" };
  const response = await handlers.business_item_update({
    request: makeRequest(body), body, params: ["business-1", "members", "user-2"]
  });
  assert.equal(response.status, 403);
  assert.equal(db.batches.length, 0);
});


class FakeInviteAcceptD1 {
  constructor({ phone = "+989123456789", invite = { id: "invite-1", business_id: "business-1", phone: "+989123456789", role: "staff" }, changes = [1, 1, 1] } = {}) {
    this.phone = phone;
    this.invite = invite;
    this.changes = changes;
    this.batches = [];
  }
  prepare(sql) {
    const db = this;
    return {
      sql, args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("FROM kh_sessions s")) return {
          user_id: "user-acceptor", csrf_token_hash: await sha256Hex(csrfToken),
          phone: db.phone, phone_verified_at: "2026-12-01T00:00:00.000Z", status: "active"
        };
        if (sql.includes("FROM kh_business_invites WHERE token_hash")) return db.invite;
        if (sql.includes("FROM kh_business_members WHERE business_id = ? AND user_id = ?")) return null;
        if (sql.includes("COUNT(*) AS total FROM kh_business_members")) return { total: 2 };
        return null;
      }
    };
  }
  async batch(statements) {
    this.batches.push(statements.map(s => ({ sql: s.sql, args: s.args })));
    return this.changes.map(changes => ({ meta: { changes } }));
  }
}

function makeInviteAcceptRequest(token, { csrf = csrfToken, cookie = true } = {}) {
  const headers = {
    origin: "https://khalija.test",
    "content-type": "application/json",
    "x-khalija-csrf": csrf
  };
  if (cookie) headers.cookie = "__Host-khalija_session=" + sessionToken;
  return new Request("https://khalija.test/api/khalija/member-invites/accept", {
    method: "POST", headers, body: JSON.stringify({ token })
  });
}

const validInviteToken = "c".repeat(64);

test("invite acceptance requires a verified account with the invited phone", async () => {
  const db = new FakeInviteAcceptD1({ phone: "+989111111111" });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.member_invite_accept({
    request: makeInviteAcceptRequest(validInviteToken), body: { token: validInviteToken }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "invite_phone_mismatch");
  assert.equal(db.batches.length, 0);
});

test("invite acceptance rejects missing or invalid CSRF before consuming the invite", async () => {
  const db = new FakeInviteAcceptD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.member_invite_accept({
    request: makeInviteAcceptRequest(validInviteToken, { csrf: "D".repeat(43) }),
    body: { token: validInviteToken }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "csrf_failed");
  assert.equal(db.batches.length, 0);
});

test("expired, revoked, or already accepted invitations cannot be redeemed", async () => {
  const db = new FakeInviteAcceptD1({ invite: null });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.member_invite_accept({
    request: makeInviteAcceptRequest(validInviteToken), body: { token: validInviteToken }
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "invite_invalid_or_expired");
  assert.equal(db.batches.length, 0);
});

test("invite acceptance reports a conflict if another request already consumed the token", async () => {
  const db = new FakeInviteAcceptD1({ changes: [0, 0, 0] });
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.member_invite_accept({
    request: makeInviteAcceptRequest(validInviteToken), body: { token: validInviteToken }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "invite_accept_conflict");
  assert.equal(db.batches.length, 1);
});

test("valid invite acceptance records membership and audit atomically", async () => {
  const db = new FakeInviteAcceptD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: fixedNow });
  const response = await handlers.member_invite_accept({
    request: makeInviteAcceptRequest(validInviteToken), body: { token: validInviteToken }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, businessId: "business-1", role: "staff" });
  assert.equal(db.batches.length, 1);
  assert.match(db.batches[0][0].sql, /UPDATE kh_business_invites/);
  assert.match(db.batches[0][1].sql, /INSERT INTO kh_business_members/);
  assert.match(db.batches[0][2].sql, /business_invite_accepted/);
});
