import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveKhalijaApiOrigin, buildKhalijaApiUrl, khalijaGetJson, KHALIJA_API_PATHS
} from "./customer-api.js";

test("requires the same HTTPS origin as the customer page", () => {
  assert.equal(resolveKhalijaApiOrigin("", "https://customer.example"), "https://customer.example");
  assert.equal(resolveKhalijaApiOrigin("https://customer.example", "https://customer.example"), "https://customer.example");
  assert.throws(() => resolveKhalijaApiOrigin("http://customer.example", "https://customer.example"), /same HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://other.example", "https://customer.example"), /same HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://user:pass@customer.example", "https://customer.example"), /same HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("https://customer.example/path", "https://customer.example"), /same HTTPS/);
  assert.throws(() => resolveKhalijaApiOrigin("", "http://customer.example"), /same HTTPS/);
});

test("builds only allow-listed same-origin API URLs and encodes query values", () => {
  const url = new URL(buildKhalijaApiUrl("", KHALIJA_API_PATHS.services, {
    q: "آرایشگاه & رنگ", city: "اندیشه", empty: "", omitted: null
  }, "https://customer.example"));
  assert.equal(url.origin, "https://customer.example");
  assert.equal(url.pathname, "/api/khalija/search/services");
  assert.equal(url.searchParams.get("q"), "آرایشگاه & رنگ");
  assert.equal(url.searchParams.get("city"), "اندیشه");
  assert.equal(url.searchParams.has("empty"), false);
  assert.throws(() => buildKhalijaApiUrl("", "/api/khalija/bookings/service", {}, "https://customer.example"), /not allowed/);
  assert.throws(() => buildKhalijaApiUrl("", "//evil.example/path", {}, "https://customer.example"), /not allowed/);
  assert.throws(() => buildKhalijaApiUrl("https://other.example", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), /same HTTPS/);
});

test("GET client uses same-origin credentials, no-store and rejects redirects", async () => {
  let captured;
  const result = await khalijaGetJson(async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ items: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  }, "", KHALIJA_API_PATHS.categories, {}, "https://customer.example");
  assert.deepEqual(result, { items: [] });
  assert.equal(new URL(captured.url).origin, "https://customer.example");
  assert.equal(captured.options.cache, "no-store");
  assert.equal(captured.options.credentials, "same-origin");
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.method, "GET");
});

test("GET client surfaces API errors and rejects HTML/non-JSON responses", async () => {
  await assert.rejects(() => khalijaGetJson(async () => new Response(
    JSON.stringify({ error: "database_unavailable" }),
    { status: 503, headers: { "content-type": "application/json" } }
  ), "", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), error => error.status === 503 && /database_unavailable/.test(error.message));
  await assert.rejects(() => khalijaGetJson(async () => new Response("<html>maintenance</html>", {
    headers: { "content-type": "text/html" }
  }), "", KHALIJA_API_PATHS.categories, {}, "https://customer.example"), /non-JSON/);
});
