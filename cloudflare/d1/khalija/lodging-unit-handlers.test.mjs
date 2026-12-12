import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBusinessHandlers } from "./business-handlers.js";
import { sha256Hex } from "./auth-crypto.js";

const token = "A".repeat(43);
const csrf = "B".repeat(43);
const now = () => new Date("2026-12-12T10:00:00.000Z");

class LodgingD1 {
  constructor() { this.writes = []; this.unit = { id: "unit-1", quantity: 4 }; }
  async batch(statements) { return statements; }
  prepare(sql) {
    const db = this;
    return {
      sql, args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("FROM kh_sessions s")) return {
          user_id: "owner-1", csrf_token_hash: await sha256Hex(csrf), status: "active"
        };
        if (sql.includes("FROM kh_businesses b")) return {
          id: "business-1", owner_user_id: "owner-1", role: null
        };
        if (sql.includes("FROM kh_lodging_units")) return db.unit;
        if (sql.includes("FROM kh_lodging_bookings")) return { used: 2 };
        return null;
      },
      async all() { return { results: [{ id: "unit-1", title: "سوئیت" }] }; },
      async run() { db.writes.push({ sql, args: this.args }); return { meta: { changes: 1 } }; }
    };
  }
}
function request(csrfValue = csrf) {
  return new Request("https://khalija.test/api/khalija/businesses/business-1/lodging-units", {
    method: "POST",
    headers: {
      origin: "https://khalija.test",
      "content-type": "application/json",
      cookie: "__Host-khalija_session=" + token,
      "x-khalija-csrf": csrfValue
    },
    body: "{}"
  });
}
const valid = {
  title: "سوئیت دو نفره", unitType: "suite", capacityGuests: 2,
  quantity: 4, pricePerNightToman: 850000,
  province: "تهران", city: "اندیشه", address: "فاز یک",
  latitude: 35.68, longitude: 51.38
};

test("manager can create a validated lodging unit in the same business", async () => {
  const db = new LodgingD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: now });
  const response = await handlers.business_collection_create({
    request: request(), body: valid, params: ["business-1", "lodging-units"]
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.item.title, valid.title);
  assert.equal(db.writes.length, 1);
  assert.match(db.writes[0].sql, /INSERT INTO kh_lodging_units/);
  assert.equal(db.writes[0].args[1], "business-1");
});

test("lodging unit creation rejects invalid coordinates and unit types", async () => {
  const db = new LodgingD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: now });
  const response = await handlers.business_collection_create({
    request: request(), body: { ...valid, unitType: "unknown", latitude: 120 },
    params: ["business-1", "lodging-units"]
  });
  assert.equal(response.status, 400);
  assert.equal(db.writes.length, 0);
});

test("lodging unit creation requires CSRF", async () => {
  const db = new LodgingD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: now });
  const response = await handlers.business_collection_create({
    request: request("C".repeat(43)), body: valid, params: ["business-1", "lodging-units"]
  });
  assert.equal(response.status, 403);
  assert.equal(db.writes.length, 0);
});

test("lodging unit inventory cannot be reduced below active reservations", async () => {
  const db = new LodgingD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: now });
  const response = await handlers.business_item_update({
    request: request(), body: { quantity: 1 }, params: ["business-1", "lodging-units", "unit-1"]
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "quantity_below_reserved_inventory");
  assert.equal(db.writes.length, 0);
});

test("lodging unit listing is scoped to the manager business", async () => {
  const db = new LodgingD1();
  const handlers = createKhalijaBusinessHandlers({ db, clock: now });
  const response = await handlers.business_collection_get({
    request: request(), params: ["business-1", "lodging-units"]
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items[0].title, "سوئیت");
});
