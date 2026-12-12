import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaManagerBookingHandlers } from "./manager-booking-handlers.js";
import { sha256Hex } from "./auth-crypto.js";

const token = "A".repeat(43);
const now = () => new Date("2026-12-12T10:00:00.000Z");

class BookingReadDb {
  constructor(role = "staff") { this.role = role; }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        if (sql.includes("FROM kh_sessions s")) return {
          user_id: "user-1", status: "active"
        };
        if (sql.includes("FROM kh_businesses b")) return {
          id: "business-1",
          owner_user_id: db.role === "owner" ? "user-1" : "other-user",
          role: db.role === "owner" ? null : db.role
        };
        return null;
      },
      async all() {
        db.lastListSql = sql;
        return { results: [{
          id: "booking-1", status: "pending",
          ...(sql.includes("customer_phone") ? {
            customer_name: "مشتری آزمایشی",
            customer_phone: "09120000000",
            customer_note: "یادداشت خصوصی"
          } : {})
        }] };
      }
    };
  }
}

function request(path) {
  return new Request("https://khalija.test" + path, {
    headers: { cookie: "__Host-khalija_session=" + token }
  });
}

test("staff booking lists omit customer name, phone and private note", async () => {
  const db = new BookingReadDb("staff");
  const handlers = createKhalijaManagerBookingHandlers({ db, clock: now });
  const response = await handlers.business_collection_get_bookings({
    request: request("/api/khalija/businesses/business-1/bookings"),
    params: ["business-1", "bookings"]
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.memberRole, "staff");
  assert.equal(Object.hasOwn(body.items[0], "customer_phone"), false);
  assert.equal(Object.hasOwn(body.items[0], "customer_name"), false);
  assert.equal(Object.hasOwn(body.items[0], "customer_note"), false);
  assert.equal(db.lastListSql.includes("customer_phone"), false);
});

test("manager booking lists include customer contact fields", async () => {
  const db = new BookingReadDb("manager");
  const handlers = createKhalijaManagerBookingHandlers({ db, clock: now });
  const response = await handlers.business_collection_get_bookings({
    request: request("/api/khalija/businesses/business-1/bookings"),
    params: ["business-1", "bookings"]
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.memberRole, "manager");
  assert.equal(body.items[0].customer_phone, "09120000000");
});

test("staff lodging booking lists omit guest personal information", async () => {
  const db = new BookingReadDb("staff");
  const handlers = createKhalijaManagerBookingHandlers({ db, clock: now });
  const response = await handlers["business_collection_get_lodging-bookings"]({
    request: request("/api/khalija/businesses/business-1/lodging-bookings"),
    params: ["business-1", "lodging-bookings"]
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(Object.hasOwn(body.items[0], "customer_phone"), false);
  assert.equal(db.lastListSql.includes("customer_phone"), false);
});

test("booking reads reject requests without a session", async () => {
  const db = new BookingReadDb("manager");
  const handlers = createKhalijaManagerBookingHandlers({ db, clock: now });
  const response = await handlers.business_collection_get_bookings({
    request: new Request("https://khalija.test/api/khalija/businesses/business-1/bookings"),
    params: ["business-1", "bookings"]
  });
  assert.equal(response.status, 401);
});

test("booking reads fail closed when the isolated D1 database is absent", async () => {
  const handlers = createKhalijaManagerBookingHandlers({ db: null, clock: now });
  const response = await handlers.business_collection_get_bookings({
    request: request("/api/khalija/businesses/business-1/bookings"),
    params: ["business-1", "bookings"]
  });
  assert.equal(response.status, 503);
});
