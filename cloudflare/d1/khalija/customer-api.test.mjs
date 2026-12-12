import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveKhalijaApiOrigin, buildKhalijaApiUrl, khalijaGetJson, KHALIJA_API_PATHS
} from "./customer-api.js";

test("requires a configured, separate HTTPS Worker origin", () => {
  assert.throws(() => resolveKhalijaApiOrigin("", "https://site.example"), /not configured/);
  assert.throws(() => resolveKhalijaApiOrigin("http://api.example", "https://site.example"), /separate HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://site.example", "https://site.example"), /separate HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://user:pass@api.example", "https://site.example"), /separate HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://api.example/path", "https://site.example"), /separate HTTPS/);
  assert.equal(resolveKhalijaApiOrigin("https://khalija-api.example", "https://site.example"), "https://khalija-api.example");
});

test("builds only allow-listed public API URLs and encodes query values", () => {
  const url = new URL(buildKhalijaApiUrl("https://api.example", KHALIJA_API_PATHS.services, {
    q: "آرایشگاه & رنگ", city: "اندیشه", empty: "", omitted: null
  }, "https://customer.example"));
  assert.equal(url.origin, "https://api.example");
  assert.equal(url.pathname, "/api/khalija/search/services");
  assert.equal(url.searchParams.get("q"), "آرایشگاه & رنگ");
  assert.equal(url.searchParams.get("city"), "اندیشه");
  assert.equal(url.searchParams.has("empty"), false);
  assert.throws(() => buildKhalijaApiUrl("https://api.example", "/api/khalija/bookings/service", {}, "https://customer.example"), /not allowed/);
  assert.throws(() => buildKhalijaApiUrl("https://api.example", "//evil.example/path", {}, "https://customer.example"), /not allowed/);
});

test("GET client uses no-store, omits credentials and rejects redirects", async () => {
  let captured;
  const result = await khalijaGetJson(async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ items: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  }, "https://api.example", KHALIJA_API_PATHS.categories, {}, "https://customer.example");
  assert.deepEqual(result, { items: [] });
  assert.equal(captured.options.cache, "no-store");
  assert.equal(captured.options.credentials, "omit");
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.method, "GET");
});

test("GET client surfaces API errors and rejects HTML/non-JSON responses", async () => {
  await assert.rejects(() => khalijaGetJson(async () => new Response(
    JSON.stringify({ error: "database_unavailable" }),
    { status: 503, headers: { "content-type": "application/json" } }
  ), "https://api.example", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), error => error.status === 503 && /database_unavailable/.test(error.message));
  await assert.rejects(() => khalijaGetJson(async () => new Response("<html>maintenance</html>", {
    headers: { "content-type": "text/html" }
  }), "https://api.example", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), /non-JSON/);
});

test("public GET client rejects a same-origin API target", async () => {
  await assert.rejects(() => khalijaGetJson(async () => {
    throw new Error("fetch must not run");
  }, "https://customer.example", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), /separate HTTPS/);
  assert.throws(() => buildKhalijaApiUrl("https://api.example", KHALIJA_API_PATHS.categories), /invalid/);
});
