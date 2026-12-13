import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaPublicHandlers } from "./public-handlers.js";

function fakeDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        async all() { calls.push({ sql, args: [] }); return { results: rows }; },
        async first() { calls.push({ sql, args: [] }); return null; },
        async run() { calls.push({ sql, args: [] }); return { meta: { changes: 1 } }; },
        bind(...args) {
          return {
            async all() { calls.push({ sql, args }); return { results: rows }; },
            async first() { calls.push({ sql, args }); return null; },
            async run() { calls.push({ sql, args }); return { meta: { changes: 1 } }; }
          };
        }
      };
      return statement;
    }
  };
}

const context = (url, extra = {}) => ({
  url: new URL(url),
  request: new Request(url, extra),
  body: extra.body
});

test("categories returns only active category rows from D1", async () => {
  const db = fakeDb([{ id: "cat-beauty", slug: "beauty" }]);
  const handlers = createKhalijaPublicHandlers({ db });
  const response = await handlers.categories();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).items, [{ id: "cat-beauty", slug: "beauty" }]);
  assert.match(db.calls[0].sql, /is_active = 1/);
});

test("service search is limited to approved businesses and available future slots", async () => {
  const db = fakeDb([]);
  const handlers = createKhalijaPublicHandlers({ db, clock: () => new Date("2026-12-12T12:00:00.000Z") });
  const response = await handlers.search_services(context("https://khalija.test/api/khalija/search/services?city=Andisheh&category=beauty"));
  assert.equal(response.status, 200);
  assert.match(db.calls[0].sql, /b\.status = 'approved'/);
  assert.match(db.calls[0].sql, /a\.reserved_count < a\.capacity/);
  assert.deepEqual(db.calls[0].args.slice(0, 3), ["2026-12-12T12:00:00.000Z", "Andisheh", "beauty"]);
});

test("lodging search rejects incomplete or invalid date ranges", async () => {
  const db = fakeDb([]);
  const handlers = createKhalijaPublicHandlers({ db });
  const response = await handlers.search_lodging(context("https://khalija.test/api/khalija/search/lodging?check_in=2026-12-20"));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "valid_check_in_and_check_out_required");
  assert.equal(db.calls.length, 0);
});

test("lodging search filters overlapping confirmed and live pending stays", async () => {
  const db = fakeDb([]);
  const handlers = createKhalijaPublicHandlers({ db, clock: () => new Date("2026-12-12T12:00:00.000Z") });
  const response = await handlers.search_lodging(context("https://khalija.test/api/khalija/search/lodging?check_in=2026-12-20&check_out=2026-12-22&guests=2"));
  assert.equal(response.status, 200);
  assert.match(db.calls[0].sql, /b\.status = 'approved'/);
  assert.match(db.calls[0].sql, /x\.status = 'confirmed'/);
  assert.match(db.calls[0].sql, /x\.hold_expires_at > \?/);
});

test("lodging search supports groups across multiple rooms and binds date placeholders in SQL order", async () => {
  const db = fakeDb([]);
  const now = "2026-12-12T12:00:00.000Z";
  const handlers = createKhalijaPublicHandlers({ db, clock: () => new Date(now) });
  const url = "https://khalija.test/api/khalija/search/lodging?province=" +
    encodeURIComponent("خراسان رضوی") + "&city=" + encodeURIComponent("مشهد") +
    "&check_in=2026-12-20&check_out=2026-12-22&guests=5";
  const response = await handlers.search_lodging(context(url));
  assert.equal(response.status, 200);
  assert.match(db.calls[0].sql, /available\.capacity_guests \* available\.units_remaining\) >= \?/);
  assert.doesNotMatch(db.calls[0].sql, /u\.capacity_guests >= \?/);
  assert.deepEqual(db.calls[0].args, [
    "2026-12-22", "2026-12-20", now,
    "خراسان رضوی", "مشهد", "2026-12-22", "2026-12-20", now,
    5, 20, 0
  ]);
});

test("report creation requires an authenticated session", async () => {
  const db = fakeDb([]);
  const handlers = createKhalijaPublicHandlers({ db });
  const request = new Request("https://khalija.test/api/khalija/reports", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://khalija.test" },
    body: JSON.stringify({ category: "complaint", description: "A sufficiently detailed complaint" })
  });
  const response = await handlers.report_create({ request, body: { category: "complaint", description: "A sufficiently detailed complaint" } });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});
