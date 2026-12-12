import test from "node:test";
import assert from "node:assert/strict";
import { createKhalijaApi } from "./api.js";

const api = createKhalijaApi();
const request = (path, method = "GET", headers = {}, body) => {
  const requestHeaders = { ...headers };
  if (method !== "GET" && !("origin" in requestHeaders)) requestHeaders.origin = "https://khalija.test";
  return new Request("https://khalija.test" + path, { method, headers: requestHeaders, body });
};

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

test("writes without an Origin header are rejected", async () => {
  const response = await api(request("/api/khalija/reports", "POST", {
    "content-type": "application/json",
    origin: ""
  }, "{}"));
  assert.equal(response.status, 403);
});

test("valid but unfinished endpoints do not pretend to work", async () => {
  const response = await api(request("/api/khalija/categories"));
  assert.equal(response.status, 501);
  assert.equal((await response.json()).error, "not_implemented");
});

test("dynamic route handlers receive validated path parameters", async () => {
  let received;
  const custom = createKhalijaApi({
    handlers: {
      business_get: ({ params }) => {
        received = params;
        return { ok: true };
      }
    }
  });
  const response = await custom(request("/api/khalija/businesses/biz_123"));
  assert.equal(response.status, 200);
  assert.deepEqual(received, ["biz_123"]);
});

test("handlers receive only the explicitly injected database", async () => {
  let received;
  const custom = createKhalijaApi({
    db: { label: "khalija-db-only" },
    handlers: { "GET /api/khalija/categories": ({ db }) => {
      received = db;
      return { ok: true };
    } }
  });
  const response = await custom(request("/api/khalija/categories"));
  assert.equal(response.status, 200);
  assert.deepEqual(received, { label: "khalija-db-only" });
});


test("admin item mutations dispatch to the shared admin handler", async () => {
  let received;
  const custom = createKhalijaApi({
    handlers: {
      admin_item_update: ({ params, body }) => {
        received = { params, body };
        return { ok: true };
      }
    }
  });
  const response = await custom(request(
    "/api/khalija/admin/businesses/biz_123/review",
    "PATCH",
    { "content-type": "application/json" },
    JSON.stringify({ status: "approved", reason: "Reviewed by platform staff" })
  ));
  assert.equal(response.status, 200);
  assert.deepEqual(received, {
    params: ["businesses", "biz_123", "review"],
    body: { status: "approved", reason: "Reviewed by platform staff" }
  });
});
