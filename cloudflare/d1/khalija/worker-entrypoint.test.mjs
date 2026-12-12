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
