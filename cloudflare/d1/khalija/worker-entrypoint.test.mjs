import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../khalija-worker.js";

test("isolated Worker delegates non-API requests only to the Khalija asset binding", async () => {
  let received;
  const request = new Request("https://khalija.test/");
  const response = await worker.fetch(request, {
    ASSETS: { fetch: async value => { received = value; return new Response("Khalija only"); } }
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "Khalija only");
  assert.equal(received, request);
});

test("isolated Worker returns 404 for non-API paths when no asset binding exists", async () => {
  const response = await worker.fetch(new Request("https://khalija.test/"), {});
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "not_found");
});

test("Khalija API fails closed without its dedicated D1 binding", async () => {
  const response = await worker.fetch(
    new Request("https://khalija.test/api/khalija/health"), {}
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_not_bound");
});

test("isolated Worker never falls back to a shared Denta or Supabase database", async () => {
  const response = await worker.fetch(new Request(
    "https://khalija.test/api/khalija/auth/otp/request",
    {
      method: "POST",
      headers: { origin: "https://khalija.test", "content-type": "application/json" },
      body: JSON.stringify({ phone: "09121234567", purpose: "login" })
    }
  ), { SUPABASE_URL: "https://denta.example", SUPABASE_PUBLISHABLE_KEY: "not-used" });
  assert.equal(response.status, 503);
});

test("API router rejects cross-origin writes even when a D1 binding is present", async () => {
  const response = await worker.fetch(new Request(
    "https://khalija.test/api/khalija/bookings/service",
    {
      method: "POST",
      headers: { origin: "https://untrusted.example", "content-type": "application/json" },
      body: JSON.stringify({ availabilityId: "slot" })
    }
  ), { KHALIJA_DB: { prepare() { throw new Error("must not query D1"); } } });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "origin_not_allowed");
});


test("isolated Worker routes public category reads through the composed D1 handlers", async () => {
  let sql = "";
  const db = {
    prepare(statement) {
      sql = statement;
      return { all: async () => ({ results: [
        { id: "cat-1", slug: "beauty", title_fa: "زیبایی", kind: "service" }
      ] }) };
    }
  };
  const response = await worker.fetch(
    new Request("https://khalija.test/api/khalija/categories"),
    { KHALIJA_DB: db }
  );
  assert.equal(response.status, 200);
  assert.match(sql, /FROM kh_categories/);
  assert.deepEqual((await response.json()).items.map(item => item.slug), ["beauty"]);
});

test("isolated Worker health check confirms only its dedicated D1 binding", async () => {
  let sql = "";
  const response = await worker.fetch(
    new Request("https://khalija.test/api/khalija/health"),
    { KHALIJA_DB: { prepare(statement) {
      sql = statement;
      return { first: async () => ({ ready: 1 }) };
    } } }
  );
  assert.equal(response.status, 200);
  assert.match(sql, /SELECT 1 AS ready/);
  assert.deepEqual(await response.json(), {
    ok: true, service: "khalija-api", state: "database_reachable"
  });
});

test("isolated Worker keeps OTP unavailable until a Khalija delivery provider is configured", async () => {
  const response = await worker.fetch(new Request(
    "https://khalija.test/api/khalija/auth/otp/request",
    {
      method: "POST",
      headers: { origin: "https://khalija.test", "content-type": "application/json" },
      body: JSON.stringify({ phone: "09121234567", purpose: "login" })
    }
  ), {
    KHALIJA_DB: { prepare() { throw new Error("OTP must fail before DB access without delivery provider"); } },
    KHALIJA_OTP_HMAC_SECRET: "x".repeat(40)
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "auth_unavailable");
});
