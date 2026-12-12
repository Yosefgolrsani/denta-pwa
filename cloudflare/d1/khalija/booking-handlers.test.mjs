import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBookingHandlers, iranCalendarDate, isAllowedBookingTransition, normalizeBookingDate, normalizeLodgingDate } from "./booking-handlers.js";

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
  const cryptoImpl = {
    subtle: {},
    randomUUID: () => "test-id",
    getRandomValues: bytes => bytes.fill(1)
  };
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
