import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createD1SqliteAdapter } from "../src/d1-sqlite-adapter.js";
import { applyMigrations } from "../src/migration-runner.js";
import { createKhalijaNodeServer } from "../src/server.js";
import { createKhalijaAuthApi } from "../../cloudflare/d1/khalija/auth-api.js";

test("real Khalija API serves seeded categories through Node HTTP and SQLite adapter", async () => {
  const dir = await mkdtemp(join(tmpdir(), "khalija-api-integration-"));
  const file = join(dir, "khalija-test.sqlite");
  const database = new Database(file);
  database.pragma("foreign_keys = ON");
  const schema = await readFile(resolve("../cloudflare/d1/khalija/0001_initial_schema.sql"), "utf8");
  applyMigrations(database, [{ name: "0001_initial_schema.sql", sql: schema }]);
  const db = createD1SqliteAdapter(database);
  const api = createKhalijaAuthApi({ db, sendOtp: undefined });
  const server = createKhalijaNodeServer({ api, staticDir: resolve("../public-khalija") });
  await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const base = "http://127.0.0.1:" + address.port;
  try {
    const health = await fetch(base + "/api/khalija/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      ok: true, service: "khalija-api", state: "database_reachable"
    });
    const categories = await fetch(base + "/api/khalija/categories");
    assert.equal(categories.status, 200);
    const data = await categories.json();
    assert.equal(data.items.length, 9);
    assert.ok(data.items.some(item => item.slug === "beauty"));
    const otpRequest = await fetch(base + "/api/khalija/auth/otp/request", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ phone: "09123456789", purpose: "login" })
    });
    assert.equal(otpRequest.status, 503);
    assert.deepEqual(await otpRequest.json(), { error: "auth_unavailable" });
    const homepage = await fetch(base + "/");
    assert.equal(homepage.status, 200);
    assert.match(await homepage.text(), /خالی‌جا|KHALIJA/i);
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
});
