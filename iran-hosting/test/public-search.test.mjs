import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createD1SqliteAdapter } from "../src/d1-sqlite-adapter.js";
import { createKhalijaPublicHandlers } from "../../cloudflare/d1/khalija/public-handlers.js";

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(resolve(here, "../../cloudflare/d1/khalija/0001_initial_schema.sql"), "utf8");

function seeded() {
  const raw = new Database(":memory:");
  raw.exec(schema);
  raw.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("owner-1", "مالک آزمایشی");
  raw.prepare(
    "INSERT INTO kh_businesses (id, owner_user_id, category_id, title, status) VALUES (?, ?, ?, ?, 'approved')"
  ).run("stay-business", "owner-1", "cat-travel", "اقامتگاه آزمایشی");
  raw.prepare(
    "INSERT INTO kh_lodging_units (id, business_id, title, capacity_guests, quantity, province, city, price_per_night_toman) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run("family-room", "stay-business", "اتاق سه‌نفره", 3, 2, "خراسان رضوی", "مشهد", 1500000);
  const db = createD1SqliteAdapter(raw);
  const handlers = createKhalijaPublicHandlers({
    db,
    clock: () => new Date("2099-01-01T00:00:00.000Z")
  });
  return { raw, handlers };
}

function searchUrl(guests) {
  return new URL(
    "https://khalija.example/api/khalija/search/lodging?province=" +
    encodeURIComponent("خراسان رضوی") +
    "&city=" + encodeURIComponent("مشهد") +
    "&check_in=2099-03-01&check_out=2099-03-03&guests=" + guests
  );
}

test("lodging search includes multiple rooms for a group and binds date filters in SQL order", async () => {
  const { raw, handlers } = seeded();
  try {
    const response = await handlers.search_lodging({ url: searchUrl(5) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].units_remaining, 2);
    assert.equal(data.items[0].capacity_guests * data.items[0].units_remaining, 6);
  } finally {
    raw.close();
  }
});

test("lodging search removes a two-room option when only one room remains for five guests", async () => {
  const { raw, handlers } = seeded();
  try {
    raw.prepare(
      "INSERT INTO kh_lodging_bookings " +
      "(id, booking_code, unit_id, business_id, customer_name, customer_phone, check_in, check_out, " +
      "guests, units_count, status, hold_expires_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)"
    ).run("hold-1", "HOLD-1", "family-room", "stay-business", "مهمان آزمایشی", "09120000000",
      "2099-03-01", "2099-03-03", 2, 1, "2099-02-28T23:59:59.000Z");

    const fiveGuests = await handlers.search_lodging({ url: searchUrl(5) });
    assert.equal((await fiveGuests.json()).items.length, 0);

    const threeGuests = await handlers.search_lodging({ url: searchUrl(3) });
    const data = await threeGuests.json();
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].units_remaining, 1);
  } finally {
    raw.close();
  }
});
