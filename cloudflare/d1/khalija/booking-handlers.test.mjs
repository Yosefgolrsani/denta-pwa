import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaBookingHandlers } from "./booking-handlers.js";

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
