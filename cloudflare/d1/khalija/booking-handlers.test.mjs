import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createKhalijaBookingHandlers, iranCalendarDate, isAllowedBookingTransition, isLodgingHoldActive, normalizeBookingDate, normalizeLodgingDate } from "./booking-handlers.js";

const request = (path, method = "POST", body = {}) => new Request("https://khalija.test" + path, {
  method,
  headers: {
    origin: "https://khalija.test",
    "content-type": "application/json"
  },
  body: method === "GET" ? undefined : JSON.stringify(body)
});

test("service booking fails closed when no dedicated D1 database is injected", async () => {
  const handlers = createKhalijaBookingHandlers({ db: null });
  const response = await handlers.service_booking_create({
    request: request("/api/khalija/bookings/service"),
    body: { availabilityId: "slot", customerName: "Test", customerPhone: "09123456789" }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "booking_unavailable");
});

test("lodging booking fails closed when no dedicated D1 database is injected", async () => {
  const handlers = createKhalijaBookingHandlers({ db: null });
  const response = await handlers.lodging_booking_create({
    request: request("/api/khalija/bookings/lodging"),
    body: {
      unitId: "unit", customerName: "Test", customerPhone: "09123456789",
      checkIn: "2027-01-01T12:00:00+03:30", checkOut: "2027-01-02T12:00:00+03:30",
      guests: 2, unitsCount: 1
    }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "booking_unavailable");
});

test("booking status changes fail closed when no dedicated D1 database is injected", async () => {
  const handlers = createKhalijaBookingHandlers({ db: null });
  const response = await handlers.booking_status_update({
    request: request("/api/khalija/bookings/id/status", "PATCH", { status: "confirmed" }),
    body: { status: "confirmed" },
    params: ["id"]
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "booking_unavailable");
});


test("booking state machine only permits safe reservation transitions", () => {
  assert.equal(isAllowedBookingTransition("pending", "confirmed"), true);
  assert.equal(isAllowedBookingTransition("pending", "cancelled"), true);
  assert.equal(isAllowedBookingTransition("pending", "rejected"), true);
  assert.equal(isAllowedBookingTransition("pending", "completed"), false);
  assert.equal(isAllowedBookingTransition("confirmed", "cancelled"), true);
  assert.equal(isAllowedBookingTransition("confirmed", "completed"), true);
  assert.equal(isAllowedBookingTransition("confirmed", "rejected"), false);
  assert.equal(isAllowedBookingTransition("cancelled", "confirmed"), false);
  assert.equal(isAllowedBookingTransition("rejected", "completed"), false);
  assert.equal(isAllowedBookingTransition("completed", "cancelled"), false);
});

test("service date parser preserves instant semantics and requires explicit timestamp timezone", () => {
  assert.equal(normalizeBookingDate("2027-01-01"), "2027-01-01T00:00:00.000Z");
  assert.equal(normalizeBookingDate("2027-02-29"), null);
  assert.equal(normalizeBookingDate("2027-01-01T12:00:00+03:30"), "2027-01-01T08:30:00.000Z");
  assert.equal(normalizeBookingDate("2027-01-01T12:00"), null);
});

test("lodging parser keeps valid calendar days as date-only strings", () => {
  assert.equal(normalizeLodgingDate("2027-01-01"), "2027-01-01");
  assert.equal(normalizeLodgingDate("2027-01-02"), "2027-01-02");
  assert.equal(normalizeLodgingDate("2027-02-29"), null);
  assert.equal(normalizeLodgingDate("not-a-date"), null);
  assert.equal(normalizeLodgingDate("2027-01-01T12:00:00+03:30"), null);
});


test("lodging today boundary follows Tehran local date, not UTC date", () => {
  assert.equal(iranCalendarDate(new Date("2026-12-11T20:29:59.000Z")), "2026-12-11");
  assert.equal(iranCalendarDate(new Date("2026-12-11T20:30:00.000Z")), "2026-12-12");
});


test("lodging hold expires at the exact deadline and invalid expiry values fail closed", () => {
  const now = new Date("2026-12-11T20:30:00.000Z");
  assert.equal(isLodgingHoldActive("2026-12-11T20:45:00.000Z", now), true);
  assert.equal(isLodgingHoldActive("2026-12-11T20:30:00.000Z", now), false);
  assert.equal(isLodgingHoldActive("2026-12-11T20:29:59.999Z", now), false);
  assert.equal(isLodgingHoldActive(null, now), false);
  assert.equal(isLodgingHoldActive("not-a-date", now), false);
});

test("lodging calendar parser accepts leap day only in leap years", () => {
  assert.equal(normalizeLodgingDate("2028-02-29"), "2028-02-29");
  assert.equal(normalizeLodgingDate("2027-02-29"), null);
  assert.equal(normalizeLodgingDate("2026-04-31"), null);
  assert.equal(normalizeLodgingDate("2026-04-30"), "2026-04-30");
});


test("invalid lodging dates are rejected before any database query or write", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      calls.push(sql);
      throw new Error("database must not be touched for invalid dates");
    }
  };
  const cryptoImpl = webcrypto;
  const handlers = createKhalijaBookingHandlers({
    db,
    cryptoImpl,
    clock: () => new Date("2026-12-11T20:30:00.000Z")
  });
  const base = {
    unitId: "unit", customerName: "Test", customerPhone: "09123456789",
    guests: 2, unitsCount: 1
  };
  const invalidBookings = [
    { ...base, checkIn: "2026-12-11", checkOut: "2026-12-13" },
    { ...base, checkIn: "2026-12-12", checkOut: "2026-12-12" },
    { ...base, checkIn: "2027-02-29", checkOut: "2027-03-02" }
  ];
  for (const body of invalidBookings) {
    const response = await handlers.lodging_booking_create({
      request: request("/api/khalija/bookings/lodging", "POST", body),
      body
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_lodging_booking_details");
  }
  assert.equal(calls.length, 0);
});


test("valid lodging booking creates a pending 15-minute hold using Tehran calendar dates", async () => {
  const calls = [];
  const inserts = [];
  const unit = {
    id: "unit-1", business_id: "business-1", title: "اتاق دو تخته",
    capacity_guests: 2, quantity: 3, business_title: "اقامتگاه آزمایشی"
  };
  const db = {
    prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          calls.push({ sql, values: this.values });
          if (sql.startsWith("INSERT INTO kh_public_booking_attempts")) {
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("INSERT INTO kh_lodging_bookings")) {
            inserts.push({ sql, values: this.values });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async first() {
          calls.push({ sql, values: this.values });
          if (sql.includes("FROM kh_lodging_units")) return unit;
          return null;
        }
      };
      return statement;
    }
  };
  const cryptoImpl = webcrypto;
  const clock = () => new Date("2026-12-11T20:30:00.000Z");
  const handlers = createKhalijaBookingHandlers({ db, cryptoImpl, clock });
  const body = {
    unitId: "unit-1", customerName: "مهمان آزمایشی", customerPhone: "09123456789",
    checkIn: "2026-12-13", checkOut: "2026-12-15", guests: 2, unitsCount: 1,
    customerNote: "ورود عصر"
  };

  const response = await handlers.lodging_booking_create({
    request: request("/api/khalija/bookings/lodging", "POST", body),
    body
  });
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.equal(payload.ok, true);
  assert.equal(payload.booking.status, "pending");
  assert.equal(payload.booking.checkIn, "2026-12-13");
  assert.equal(payload.booking.checkOut, "2026-12-15");
  assert.equal(payload.booking.holdExpiresAt, "2026-12-11T20:45:00.000Z");
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].values[2], "unit-1");
  assert.equal(inserts[0].values[7], "2026-12-13");
  assert.equal(inserts[0].values[8], "2026-12-15");
  assert.equal(inserts[0].values[11], "2026-12-11T20:45:00.000Z");
  assert.ok(calls.some(call => call.sql.includes("FROM kh_lodging_units")));
});

test("lodging guest capacity is rejected before creating a booking", async () => {
  const inserts = [];
  const db = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async run() {
          if (sql.startsWith("INSERT INTO kh_public_booking_attempts")) return { meta: { changes: 1 } };
          if (sql.startsWith("INSERT INTO kh_lodging_bookings")) inserts.push(this.values);
          return { meta: { changes: 1 } };
        },
        async first() {
          if (sql.includes("FROM kh_lodging_units")) {
            return { id: "unit-1", business_id: "business-1", title: "اتاق", capacity_guests: 2, quantity: 2, business_title: "اقامتگاه" };
          }
          return null;
        }
      };
    }
  };
  const cryptoImpl = webcrypto;
  const handlers = createKhalijaBookingHandlers({
    db, cryptoImpl, clock: () => new Date("2026-12-11T20:30:00.000Z")
  });
  const body = {
    unitId: "unit-1", customerName: "مهمان آزمایشی", customerPhone: "09123456789",
    checkIn: "2026-12-13", checkOut: "2026-12-15", guests: 3, unitsCount: 1
  };
  const response = await handlers.lodging_booking_create({
    request: request("/api/khalija/bookings/lodging", "POST", body), body
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "guest_capacity_exceeded");
  assert.equal(inserts.length, 0);
});
