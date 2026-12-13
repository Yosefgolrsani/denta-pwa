import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaApi } from "./api.js";

const base = "https://khalija.test";
function makeRequest(path, method) {
  const headers = method === "GET" ? {} : {
    origin: base,
    "content-type": "application/json"
  };
  return new Request(base + path, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: "{}" })
  });
}

test("manager service and availability routes dispatch to their dedicated handlers", async () => {
  const cases = [
    ["GET", "/api/khalija/businesses/biz_123/services", "business_collection_get", ["biz_123", "services"]],
    ["GET", "/api/khalija/businesses/biz_123/availability", "business_collection_get", ["biz_123", "availability"]],
    ["GET", "/api/khalija/businesses/biz_123/bookings", "business_collection_get_bookings", ["biz_123", "bookings"]],
    ["GET", "/api/khalija/businesses/biz_123/lodging-bookings", "business_collection_get_lodging-bookings", ["biz_123", "lodging-bookings"]],
    ["POST", "/api/khalija/businesses/biz_123/services", "business_collection_create", ["biz_123", "services"]],
    ["POST", "/api/khalija/businesses/biz_123/availability", "business_collection_create", ["biz_123", "availability"]],
    ["PATCH", "/api/khalija/businesses/biz_123/services/svc_456", "business_item_update", ["biz_123", "services", "svc_456"]],
    ["PATCH", "/api/khalija/businesses/biz_123/availability/slot_789", "business_item_update", ["biz_123", "availability", "slot_789"]],
    ["GET", "/api/khalija/businesses/biz_123/members", "business_collection_get", ["biz_123", "members"]],
    ["POST", "/api/khalija/businesses/biz_123/members", "business_collection_create", ["biz_123", "members"]],
    ["PATCH", "/api/khalija/businesses/biz_123/members/user_456", "business_item_update", ["biz_123", "members", "user_456"]]
  ];

  cases.push(["POST", "/api/khalija/member-invites/accept", "member_invite_accept", []]);

  for (const [method, path, handlerId, expectedParams] of cases) {
    let received;
    const api = createKhalijaApi({
      handlers: {
        [handlerId]: context => {
          received = { method: context.method, params: context.params };
          return { ok: true };
        }
      }
    });
    const response = await api(makeRequest(path, method));
    assert.equal(response.status, 200, method + " " + path);
    assert.deepEqual(received, { method, params: expectedParams });
  }
});

test("customer booking routes dispatch to dedicated handlers", async () => {
  const cases = [
    ["POST", "/api/khalija/bookings/service", "service_booking_create"],
    ["POST", "/api/khalija/bookings/lodging", "lodging_booking_create"],
    ["PATCH", "/api/khalija/bookings/book_123/status", "booking_status_update"]
  ];
  for (const [method, path, handlerId] of cases) {
    let called = false;
    const api = createKhalijaApi({
      handlers: { [handlerId]: () => { called = true; return { ok: true }; } }
    });
    const response = await api(makeRequest(path, method));
    assert.equal(response.status, 200, method + " " + path);
    assert.equal(called, true);
  }
});
