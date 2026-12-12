import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createD1SqliteAdapter } from "../src/d1-sqlite-adapter.js";

function fixture() {
  const raw = new Database(":memory:");
  raw.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE)");
  return { raw, db: createD1SqliteAdapter(raw) };
}

test("prepare, bind, first, and all preserve D1-style results", async () => {
  const { raw, db } = fixture();
  try {
    await db.prepare("INSERT INTO items (label) VALUES (?)").bind("آزمایشی").run();
    assert.deepEqual(await db.prepare("SELECT id, label FROM items WHERE label = ?").bind("آزمایشی").first(),
      { id: 1, label: "آزمایشی" });
    assert.equal(await db.prepare("SELECT label FROM items WHERE id = ?").bind(99).first("label"), null);
    assert.deepEqual((await db.prepare("SELECT label FROM items ORDER BY id").all()).results,
      [{ label: "آزمایشی" }]);
  } finally { raw.close(); }
});

test("run returns affected-row metadata compatible with D1 handlers", async () => {
  const { raw, db } = fixture();
  try {
    const inserted = await db.prepare("INSERT INTO items (label) VALUES (?)").bind("one").run();
    assert.equal(inserted.success, true);
    assert.equal(inserted.meta.changes, 1);
    assert.equal(inserted.meta.last_row_id, 1);
    const updated = await db.prepare("UPDATE items SET label = ? WHERE id = ?").bind("two", 1).run();
    assert.equal(updated.meta.changes, 1);
    const unchanged = await db.prepare("DELETE FROM items WHERE id = ?").bind(999).run();
    assert.equal(unchanged.meta.changes, 0);
  } finally { raw.close(); }
});

test("batch commits all statements and returns ordered results", async () => {
  const { raw, db } = fixture();
  try {
    const results = await db.batch([
      db.prepare("INSERT INTO items (label) VALUES (?)").bind("first"),
      db.prepare("INSERT INTO items (label) VALUES (?)").bind("second")
    ]);
    assert.deepEqual(results.map(item => item.meta.changes), [1, 1]);
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM items").first()).count, 2);
  } finally { raw.close(); }
});

test("batch rolls back every statement when a later statement fails", async () => {
  const { raw, db } = fixture();
  try {
    await assert.rejects(() => db.batch([
      db.prepare("INSERT INTO items (label) VALUES (?)").bind("committed-never"),
      db.prepare("INSERT INTO items (label) VALUES (?)").bind("committed-never")
    ]));
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM items").first()).count, 0);
  } finally { raw.close(); }
});

test("batch rejects statements created by another adapter", async () => {
  const first = fixture();
  const second = fixture();
  try {
    const foreignStatement = second.db.prepare("INSERT INTO items (label) VALUES (?)").bind("wrong-db");
    await assert.rejects(() => first.db.batch([foreignStatement]), /belong to this database adapter/);
    assert.equal((await first.db.prepare("SELECT COUNT(*) AS count FROM items").first()).count, 0);
  } finally { first.raw.close(); second.raw.close(); }
});

test("adapter enables foreign keys and validates its configuration", () => {
  const raw = new Database(":memory:");
  try {
    const db = createD1SqliteAdapter(raw);
    assert.ok(db);
    assert.equal(raw.pragma("foreign_keys", { simple: true }), 1);
    assert.throws(() => createD1SqliteAdapter(raw, { busyTimeoutMs: -1 }), /busyTimeoutMs/);
    assert.throws(() => createD1SqliteAdapter(null), /better-sqlite3/);
  } finally { raw.close(); }
});
