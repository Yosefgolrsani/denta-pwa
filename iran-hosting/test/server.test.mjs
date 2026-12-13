import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKhalijaNodeServer } from "../src/server.js";

async function withServer(run) {
  const dir = await mkdtemp(join(tmpdir(), "khalija-node-host-"));
  await writeFile(join(dir, "index.html"), "<h1>Khalija test</h1>");
  const server = createKhalijaNodeServer({
    staticDir: dir,
    api: async request => new Response(JSON.stringify({
      ok: true, method: request.method, path: new URL(request.url).pathname
    }), { headers: { "content-type": "application/json" } })
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try { await run("http://127.0.0.1:" + address.port); }
  finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
}

test("serves Khalija index with security headers", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Khalija test/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=(self)");
  });
});

test("forwards only Khalija API paths to the injected API handler", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/khalija/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true, method: "GET", path: "/api/khalija/health"
    });
    const missing = await fetch(base + "/api/other");
    assert.equal(missing.status, 404);
  });
});

test("forwards a JSON POST body without breaking Fetch request construction", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/khalija/test", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ value: "khalija" })
    });
    assert.equal(response.status, 200);
  });
});

test("rejects methods not allowed for static assets", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/", { method: "POST" });
    assert.equal(response.status, 405);
  });
});

test("does not expose directory listings or missing files", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/not-present");
    assert.equal(response.status, 404);
  });
});
