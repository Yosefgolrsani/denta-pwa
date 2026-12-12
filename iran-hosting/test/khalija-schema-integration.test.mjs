import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import { createD1SqliteAdapter } from "../src/d1-sqlite-adapter.js";

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(here, "../../cloudflare/d1/khalija/0001_initial_schema.sql");
const schema = readFileSync(schemaPath, "utf8");


async function runConcurrentSqliteInserts(file, attempts) {
  const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workers = attempts.map(({ sql, params }) => new Worker(
    new URL("./sqlite-race-worker.cjs", import.meta.url),
    { workerData: { file, gate, sql, params } }
  ));
  const ready = workers.map(worker => new Promise((resolve, reject) => {
    worker.once("message", message => {
      if (message.type === "ready") resolve();
      else reject(new Error(message.error || "SQLite race worker failed before readiness"));
    });
    worker.once("error", reject);
    worker.once("exit", code => {
      if (code !== 0) reject(new Error("SQLite race worker exited with code " + code));
    });
  }));
  await Promise.all(ready);
  Atomics.store(new Int32Array(gate), 0, 1);
  Atomics.notify(new Int32Array(gate), 0, workers.length);
  return Promise.all(workers.map(worker => new Promise((resolve, reject) => {
    worker.once("message", message => {
      if (message.type === "result") resolve(message.result);
      else reject(new Error(message.error || "SQLite race worker failed"));
    });
    worker.once("error", reject);
    worker.once("exit", code => {
      if (code !== 0) reject(new Error("SQLite race worker exited with code " + code));
    });
  })));
}

function seeded() {
  const raw = new Database(":memory:");
  raw.exec(schema);
  const db = createD1SqliteAdapter(raw);
  raw.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("owner-1", "مالک آزمایشی");
  raw.prepare(
    "INSERT INTO kh_businesses (id, owner_user_id, category_id, title, status) VALUES (?, ?, ?, ?, 'approved')"
  ).run("business-1", "owner-1", "cat-beauty", "کسب‌وکار آزمایشی");
  raw.prepare(
    "INSERT INTO kh_services (id, business_id, title, duration_minutes) VALUES (?, ?, ?, ?)"
  ).run("service-1", "business-1", "خدمت آزمایشی", 30);
  raw.prepare(
    "INSERT INTO kh_availability (id, business_id, service_id, starts_at, ends_at, capacity, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run("slot-1", "business-1", "service-1", "2099-01-01T10:00:00.000Z",
    "2099-01-01T10:30:00.000Z", 1, "owner-1");
  raw.prepare(
    "INSERT INTO kh_lodging_units (id, business_id, title, quantity) VALUES (?, ?, ?, ?)"
  ).run("unit-1", "business-1", "اتاق آزمایشی", 1);
  return { raw, db };
}

test("actual Khalija schema migrates and exposes its seeded active categories", async () => {
  const { raw, db } = seeded();
  try {
    const categories = await db.prepare(
      "SELECT slug FROM kh_categories WHERE is_active = 1 ORDER BY sort_order"
    ).all();
    assert.equal(categories.results.length, 9);
    assert.ok(categories.results.some(row => row.slug === "beauty"));
    assert.ok(categories.results.some(row => row.slug === "travel"));
    assert.equal(raw.pragma("foreign_keys", { simple: true }), 1);
  } finally { raw.close(); }
});

test("actual service-capacity trigger rejects the second booking for the last place", async () => {
  const { raw, db } = seeded();
  const insert = id => db.prepare(
    "INSERT INTO kh_service_bookings (id, booking_code, availability_id, business_id, customer_name, customer_phone, quantity) " +
    "VALUES (?, ?, 'slot-1', 'business-1', ?, ?, 1)"
  ).bind(id, "CODE-" + id, "مشتری آزمایشی", "09120000000");
  try {
    const first = await insert("booking-1").run();
    assert.equal(first.meta.changes, 1);
    assert.equal((await db.prepare("SELECT reserved_count FROM kh_availability WHERE id = 'slot-1'").first()).reserved_count, 1);
    await assert.rejects(() => insert("booking-2").run(), /SERVICE_CAPACITY_UNAVAILABLE/);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM kh_service_bookings").first()).n, 1);
  } finally { raw.close(); }
});

test("two independent SQLite connections cannot reserve the same final service place", async () => {
  const directory = mkdtempSync(join(tmpdir(), "khalija-race-"));
  const file = join(directory, "khalija-test.sqlite");
  const firstRaw = new Database(file);
  firstRaw.pragma("busy_timeout = 5000");
  firstRaw.exec(schema);
  try {
    firstRaw.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("owner-1", "مالک آزمایشی");
    firstRaw.prepare(
      "INSERT INTO kh_businesses (id, owner_user_id, category_id, title, status) VALUES (?, ?, ?, ?, 'approved')"
    ).run("business-1", "owner-1", "cat-beauty", "کسب‌وکار آزمایشی");
    firstRaw.prepare(
      "INSERT INTO kh_services (id, business_id, title, duration_minutes) VALUES (?, ?, ?, ?)"
    ).run("service-1", "business-1", "خدمت آزمایشی", 30);
    firstRaw.prepare(
      "INSERT INTO kh_availability (id, business_id, service_id, starts_at, ends_at, capacity, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run("slot-1", "business-1", "service-1", "2099-01-01T10:00:00.000Z",
      "2099-01-01T10:30:00.000Z", 1, "owner-1");

    const sql = "INSERT INTO kh_service_bookings " +
      "(id, booking_code, availability_id, business_id, customer_name, customer_phone, quantity) " +
      "VALUES (?, ?, 'slot-1', 'business-1', ?, ?, 1)";
    const results = await runConcurrentSqliteInserts(file, [
      { sql, params: ["race-booking-a", "RACE-race-booking-a", "مشتری آزمایشی", "09120000000"] },
      { sql, params: ["race-booking-b", "RACE-race-booking-b", "مشتری آزمایشی", "09120000000"] }
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.filter(result => result.status === "rejected").length, 1);
    assert.equal(firstRaw.prepare("SELECT COUNT(*) AS n FROM kh_service_bookings").get().n, 1);
    assert.equal(firstRaw.prepare("SELECT reserved_count FROM kh_availability WHERE id = 'slot-1'").get().reserved_count, 1);
  } finally {
    firstRaw.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("two independent SQLite connections cannot book the same final lodging unit for overlapping dates", async () => {
  const directory = mkdtempSync(join(tmpdir(), "khalija-lodging-race-"));
  const file = join(directory, "khalija-test.sqlite");
  const firstRaw = new Database(file);
  firstRaw.pragma("busy_timeout = 5000");
  firstRaw.exec(schema);
  try {
    firstRaw.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("owner-1", "مالک آزمایشی");
    firstRaw.prepare(
      "INSERT INTO kh_businesses (id, owner_user_id, category_id, title, status) VALUES (?, ?, ?, ?, 'approved')"
    ).run("business-1", "owner-1", "cat-travel", "اقامتگاه آزمایشی");
    firstRaw.prepare(
      "INSERT INTO kh_lodging_units (id, business_id, title, quantity) VALUES (?, ?, ?, ?)"
    ).run("unit-1", "business-1", "اتاق آزمایشی", 1);

    const sql = "INSERT INTO kh_lodging_bookings " +
      "(id, booking_code, unit_id, business_id, customer_name, customer_phone, check_in, check_out, guests, units_count, hold_expires_at) " +
      "VALUES (?, ?, 'unit-1', 'business-1', 'مهمان آزمایشی', '09120000000', '2099-07-01', '2099-07-04', 1, 1, '2099-06-30T23:59:59.000Z')";
    const results = await runConcurrentSqliteInserts(file, [
      { sql, params: ["race-stay-a", "RACE-ROOM-race-stay-a"] },
      { sql, params: ["race-stay-b", "RACE-ROOM-race-stay-b"] }
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.filter(result => result.status === "rejected").length, 1);
    assert.equal(firstRaw.prepare("SELECT COUNT(*) AS n FROM kh_lodging_bookings").get().n, 1);
    assert.equal(firstRaw.prepare(
      "SELECT SUM(units_count) AS n FROM kh_lodging_bookings WHERE unit_id = 'unit-1' AND status IN ('pending', 'confirmed')"
    ).get().n, 1);
  } finally {
    firstRaw.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("actual service cancellation restores capacity once", async () => {
  const { raw, db } = seeded();
  try {
    await db.prepare(
      "INSERT INTO kh_service_bookings (id, booking_code, availability_id, business_id, customer_name, customer_phone, quantity) " +
      "VALUES ('booking-1', 'CODE-1', 'slot-1', 'business-1', 'مشتری', '09120000000', 1)"
    ).run();
    await db.prepare("UPDATE kh_service_bookings SET status = 'cancelled' WHERE id = 'booking-1'").run();
    assert.equal((await db.prepare("SELECT reserved_count FROM kh_availability WHERE id = 'slot-1'").first()).reserved_count, 0);
    await db.prepare("UPDATE kh_service_bookings SET status = 'cancelled' WHERE id = 'booking-1'").run();
    assert.equal((await db.prepare("SELECT reserved_count FROM kh_availability WHERE id = 'slot-1'").first()).reserved_count, 0);
  } finally { raw.close(); }
});

test("actual lodging overlap trigger prevents booking beyond unit quantity", async () => {
  const { raw, db } = seeded();
  try {
    const insert = (id, checkIn, checkOut) => db.prepare(
      "INSERT INTO kh_lodging_bookings (id, booking_code, unit_id, business_id, customer_name, customer_phone, check_in, check_out, guests, units_count, hold_expires_at) " +
      "VALUES (?, ?, 'unit-1', 'business-1', 'مهمان آزمایشی', '09120000000', ?, ?, 1, 1, '2099-12-31T23:59:59.000Z')"
    ).bind(id, "ROOM-" + id, checkIn, checkOut);
    await insert("stay-1", "2099-05-01", "2099-05-04").run();
    await assert.rejects(() => insert("stay-2", "2099-05-03", "2099-05-05").run(),
      /LODGING_CAPACITY_UNAVAILABLE/);
    await insert("stay-3", "2099-05-04", "2099-05-06").run();
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM kh_lodging_bookings").first()).n, 2);
  } finally { raw.close(); }
});

test("actual lodging trigger rejects confirmation after the temporary hold expired", async () => {
  const { raw, db } = seeded();
  try {
    await db.prepare(
      "INSERT INTO kh_lodging_bookings (id, booking_code, unit_id, business_id, customer_name, customer_phone, check_in, check_out, guests, units_count, hold_expires_at) " +
      "VALUES ('stay-expired', 'ROOM-EXPIRED', 'unit-1', 'business-1', 'مهمان', '09120000000', '2099-06-01', '2099-06-02', 1, 1, '2000-01-01T00:00:00.000Z')"
    ).run();
    await assert.rejects(() => db.prepare(
      "UPDATE kh_lodging_bookings SET status = 'confirmed' WHERE id = 'stay-expired'"
    ).run(), /LODGING_HOLD_EXPIRED/);
    assert.equal((await db.prepare("SELECT status FROM kh_lodging_bookings WHERE id = 'stay-expired'").first()).status, "pending");
  } finally { raw.close(); }
});
