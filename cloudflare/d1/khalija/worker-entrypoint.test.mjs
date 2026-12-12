import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../khalija-worker.js";

test("isolated Khalija Worker exposes only its API namespace", async () => {
  const response = await worker.fetch(new Request("https://khalija-api.test/"), {});
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "not_found");
});

test("isolated Khalija health check fails closed without its dedicated D1 binding", async () => {
  const response = await worker.fetch(
    new Request("https://khalija-api.test/api/khalija/health"),
    {}
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).state, "database_not_bound");
});

test("isolated Khalija Worker never falls back to a shared database", async () => {
  const response = await worker.fetch(new Request(
    "https://khalija-api.test/api/khalija/auth/otp/request",
    {
      method: "POST",
      headers: { origin: "https://khalija-api.test", "content-type": "application/json" },
      body: JSON.stringify({ phone: "09121234567", purpose: "login" })
    }
  ), { SUPABASE_URL: "https://denta.example", SUPABASE_PUBLISHABLE_KEY: "not-used" });
  assert.equal(response.status, 503);
});

test("isolated Worker permits GET only from the explicitly configured Khalija customer origin", async () => {
  const origin = "https://khalija-preview.example";
  const env = { KHALIJA_CUSTOMER_ORIGINS: origin };
  const allowed = await worker.fetch(new Request("https://khalija-api.test/api/khalija/categories", {
    headers: { origin }
  }), env);
  assert.equal(allowed.status, 503);
  assert.equal(allowed.headers.get("access-control-allow-origin"), origin);
  assert.equal(allowed.headers.get("vary"), "Origin");

  const denied = await worker.fetch(new Request("https://khalija-api.test/api/khalija/categories", {
    headers: { origin: "https://untrusted.example" }
  }), env);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, "origin_not_allowed");
});

test("isolated Worker blocks cross-origin booking writes even from the allowlisted customer origin", async () => {
  const origin = "https://khalija-preview.example";
  const response = await worker.fetch(new Request("https://khalija-api.test/api/khalija/bookings/service", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ availabilityId: "slot" })
  }), { KHALIJA_CUSTOMER_ORIGINS: origin });
  assert.equal(response.status, 405);
  assert.equal((await response.json()).error, "cross_origin_method_not_allowed");
});

test("isolated Worker answers allowed public GET preflight without enabling writes", async () => {
  const origin = "https://khalija-preview.example";
  const response = await worker.fetch(new Request("https://khalija-api.test/api/khalija/categories", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" }
  }), { KHALIJA_CUSTOMER_ORIGINS: origin });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, OPTIONS");
});
