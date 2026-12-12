import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptCategory, adaptServiceSearchItem, adaptLodgingSearchItem, adaptItems
} from "./customer-adapters.js";

test("category adapter maps the D1 Persian title to the customer view model", () => {
  assert.deepEqual(adaptCategory({
    id: "cat-1", parent_id: null, slug: "beauty", title_fa: "زیبایی", kind: "service"
  }), {
    id: "cat-1", parent_id: null, slug: "beauty", name_fa: "زیبایی", kind: "service"
  });
  assert.equal(adaptCategory({ id: "cat-1", slug: "beauty" }), null);
});

test("service adapter maps flat D1 rows to the nested customer view model", () => {
  const item = adaptServiceSearchItem({
    availability_id: "slot-1", business_id: "biz-1", business_title: "آرایشگاه",
    province: "تهران", city: "اندیشه", address: "خیابان نمونه",
    latitude: "35.7", longitude: "51.3", category: "beauty", category_title: "زیبایی",
    service_id: "svc-1", service_title: "کوتاهی مو", duration_minutes: 45,
    price_toman: 120000, starts_at: "2027-01-01T10:00:00.000Z",
    ends_at: "2027-01-01T10:45:00.000Z", capacity_remaining: 2
  });
  assert.equal(item.id, "slot-1");
  assert.equal(item.business.name, "آرایشگاه");
  assert.equal(item.business.category.name_fa, "زیبایی");
  assert.equal(item.business.location_lat, 35.7);
  assert.equal(item.service.title, "کوتاهی مو");
  assert.equal(item.service.price_amount, 120000);
  assert.equal(item.price_amount, 120000);
  assert.equal(item.capacity_remaining, 2);
  assert.equal(item.note, "");
  assert.equal(adaptServiceSearchItem({ availability_id: "slot-1" }), null);
});

test("service adapter preserves missing price and coordinates as null", () => {
  const item = adaptServiceSearchItem({
    availability_id: "slot-1", business_id: "biz-1", service_id: "svc-1",
    starts_at: "2027-01-01T10:00:00Z", ends_at: "2027-01-01T10:30:00Z",
    price_toman: null, latitude: null, longitude: null, capacity_remaining: 1
  });
  assert.equal(item.price_amount, null);
  assert.equal(item.business.location_lat, null);
  assert.equal(item.business.location_lng, null);
});

test("lodging adapter maps inventory, price, coordinates and address without inventing description", () => {
  const item = adaptLodgingSearchItem({
    unit_id: "unit-1", business_id: "biz-2", business_title: "مهمان‌پذیر",
    unit_title: "اتاق دو تخته", unit_type: "room", capacity_guests: 2,
    price_per_night_toman: "850000", province: "مازندران", city: "ساری",
    address: "نشانی نمونه", latitude: "36.56", longitude: "53.06", units_remaining: 3
  });
  assert.equal(item.business_name, "مهمان‌پذیر");
  assert.equal(item.nightly_rate, 850000);
  assert.equal(item.inventory_remaining, 3);
  assert.equal(item.location_lat, 36.56);
  assert.equal(item.address, "نشانی نمونه");
  assert.equal(item.description, "");
  assert.equal(adaptLodgingSearchItem({ unit_id: "unit-1" }), null);
});

test("adaptItems ignores malformed rows and non-array payloads", () => {
  assert.deepEqual(adaptItems([{ id: "ok", slug: "a", title_fa: "الف" }, null], adaptCategory).length, 1);
  assert.deepEqual(adaptItems(null, adaptCategory), []);
});
