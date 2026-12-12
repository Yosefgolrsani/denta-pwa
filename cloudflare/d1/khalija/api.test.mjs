import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaApi } from "./api.js";

const api = createKhalijaApi();
const request = (path, method = "GET", headers = {}, body) =>
  new Request("https://khalija.test" + path, { method, headers, body });

test("health reports skeleton state without a database", async () => {
  const response = await api(request("/api/khalija/health"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "skeleton_only");
});

test("unknown route is not found", async () => {
  const response = await api(request("/api/khalija/not-a-route"));
  assert.equal(response.status, 404);
});

test("known route rejects an unsupported method", async () => {
  const response = await api(request("/api/khalija/categories", "DELETE"));
  assert.equal(response.status, 405);
  assert.match(response.headers.get("allow"), /GET/);
});

test("write requires JSON content type", async () => {
  const response = await api(request("/api/khalija/reports", "POST", { "content-type": "text/plain" }, "x"));
  assert.equal(response.status, 415);
});

test("malformed JSON is rejected", async () => {
  const response = await api(request("/api/khalija/reports", "POST", { "content-type": "application/json" }, "{"));
  assert.equal(response.status, 400);
});

test("oversized request is rejected", async () => {
  const payload = JSON.stringify({ text: "x".repeat(17 * 1024) });
  const response = await api(request("/api/khalija/reports", "POST", { "content-type": "application/json" }, payload));
  assert.equal(response.status, 413);
});

test("cross-origin writes are rejected", async () => {
  const response = await api(request("/api/khalija/reports", "POST", {
    "content-type": "application/json",
    origin: "https://evil.example"
  }, "{}"));
  assert.equal(response.status, 403);
});

test("valid but unfinished endpoints do not pretend to work", async () => {
  const response = await api(request("/api/khalija/categories"));
  assert.equal(response.status, 501);
  assert.equal((await response.json()).error, "not_implemented");
});

test("handlers receive only the explicitly injected database", async () => {
  let received;
  const custom = createKhalijaApi({
    db: { label: "khalija-db-only" },
    handlers: { "GET " + /^\\/api\\/khalija\\/categories$/.source: ({ db }) => {
      received = db;
      return { ok: true };
    } }
  });
  const response = await custom(request("/api/khalija/categories"));
  assert.equal(response.status, 200);
  assert.deepEqual(received, { label: "khalija-db-only" });
});
