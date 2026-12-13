import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { readFile } from "node:fs/promises";
import { applyMigrations, verifyMigrations } from "../src/migration-runner.js";

const schemaUrl = new URL("../../cloudflare/d1/khalija/0001_initial_schema.sql", import.meta.url);

test("applies the real Khalija schema once and records its checksum", async () => {
  const sql = await readFile(schemaUrl, "utf8");
  const db = new Database(":memory:");
  try {
    const migration = { name: "0001_initial_schema.sql", sql };
    const first = applyMigrations(db, [migration]);
    assert.deepEqual(first.applied, [migration.name]);
    assert.deepEqual(first.unchanged, []);
    const second = applyMigrations(db, [migration]);
    assert.deepEqual(second.applied, []);
    assert.deepEqual(second.unchanged, [migration.name]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kh_categories WHERE is_active = 1").get().n, 9);
  } finally { db.close(); }
});

test("verifies an installed schema read-only without migration permission", async () => {
  const sql = await readFile(schemaUrl, "utf8");
  const db = new Database(":memory:");
  try {
    const migration = { name: "0001_initial_schema.sql", sql };
    applyMigrations(db, [migration]);
    assert.deepEqual(verifyMigrations(db, [migration]), {
      verified: [migration.name]
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kh_categories WHERE is_active = 1").get().n, 9);
  } finally { db.close(); }
});

test("read-only startup verification fails closed for an uninitialized database", () => {
  const db = new Database(":memory:");
  try {
    assert.throws(
      () => verifyMigrations(db, [{ name: "0001_example.sql", sql: "CREATE TABLE sample (id INTEGER);" }]),
      /not initialized/
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='sample'").get().n, 0);
  } finally { db.close(); }
});

test("rejects edited content for an already-applied migration", () => {
  const db = new Database(":memory:");
  try {
    const migration = { name: "0001_example.sql", sql: "CREATE TABLE sample (id INTEGER);" };
    applyMigrations(db, [migration]);
    assert.throws(() => applyMigrations(db, [{ ...migration, sql: migration.sql + " -- changed" }]),
      /was modified/);
  } finally { db.close(); }
});

test("rolls back a failed migration without recording it", () => {
  const db = new Database(":memory:");
  try {
    const migration = { name: "0001_broken.sql", sql: "CREATE TABLE temporary (id INTEGER); INVALID SQL;" };
    assert.throws(() => applyMigrations(db, [migration]));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='temporary'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM khalija_schema_migrations").get().n, 0);
  } finally { db.close(); }
});

test("rejects unsafe migration names and duplicates", () => {
  const db = new Database(":memory:");
  try {
    assert.throws(() => applyMigrations(db, [{ name: "../001_bad.sql", sql: "SELECT 1;" }]), /numbered/);
    const item = { name: "0001_ok.sql", sql: "SELECT 1;" };
    assert.throws(() => applyMigrations(db, [item, item]), /Duplicate/);
  } finally { db.close(); }
});
