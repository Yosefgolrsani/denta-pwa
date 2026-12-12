import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVerifiedBackup } from "../src/backup.js";

test("creates a backup that reopens and passes SQLite integrity_check", async () => {
  const directory = await mkdtemp(join(tmpdir(), "khalija-backup-"));
  const sourcePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backups", "snapshot.sqlite");
  const source = new Database(sourcePath);
  try {
    source.exec("CREATE TABLE sample (id INTEGER PRIMARY KEY, value TEXT NOT NULL); INSERT INTO sample(value) VALUES ('saved');");
    const result = await createVerifiedBackup(source, backupPath, Database);
    assert.equal(result.path, backupPath);
    assert.equal(result.integrity, "ok");
    const restored = new Database(backupPath, { readonly: true, fileMustExist: true });
    try {
      assert.equal(restored.prepare("SELECT value FROM sample WHERE id=1").get().value, "saved");
    } finally { restored.close(); }
  } finally {
    source.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses to overwrite the live database as its own backup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "khalija-backup-"));
  const sourcePath = join(directory, "source.sqlite");
  const source = new Database(sourcePath);
  try {
    await assert.rejects(() => createVerifiedBackup(source, sourcePath, Database), /must differ/);
  } finally {
    source.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("restores a real Khalija schema backup into a separate writable database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "khalija-restore-"));
  const sourcePath = join(directory, "live-khalija.sqlite");
  const backupPath = join(directory, "backups", "snapshot.sqlite");
  const restorePath = join(directory, "restored", "khalija.sqlite");
  const source = new Database(sourcePath);
  let backup;
  let restored;
  try {
    source.pragma("foreign_keys = ON");
    const schema = await (await import("node:fs/promises")).readFile(
      new URL("../../cloudflare/d1/khalija/0001_initial_schema.sql", import.meta.url), "utf8"
    );
    source.exec(schema);
    source.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("restore-owner", "آزمایش بازیابی");
    source.prepare(
      "INSERT INTO kh_businesses (id, owner_user_id, title, status) VALUES (?, ?, ?, ?)"
    ).run("restore-business", "restore-owner", "کسب‌وکار آزمایشی بازیابی", "pending");

    const result = await createVerifiedBackup(source, backupPath, Database);
    assert.equal(result.integrity, "ok");

    await (await import("node:fs/promises")).mkdir(join(directory, "restored"), { recursive: true });
    backup = new Database(backupPath, { readonly: true, fileMustExist: true });
    assert.equal(backup.prepare("SELECT title FROM kh_businesses WHERE id = ?")
      .get("restore-business").title, "کسب‌وکار آزمایشی بازیابی");
    backup.close();
    backup = undefined;

    // Simulate restoring the verified snapshot as a distinct live database file.
    await (await import("node:fs/promises")).copyFile(backupPath, restorePath);
    restored = new Database(restorePath);
    restored.pragma("foreign_keys = ON");
    assert.equal(restored.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(restored.prepare("SELECT display_name FROM kh_users WHERE id = ?")
      .get("restore-owner").display_name, "آزمایش بازیابی");
    assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM kh_businesses WHERE id = ?")
      .get("restore-business").n, 1);

    // Confirm the restored database is writable and retains referential integrity.
    restored.prepare("INSERT INTO kh_users (id, display_name) VALUES (?, ?)").run("restore-second", "پس از بازیابی");
    assert.equal(restored.pragma("foreign_key_check").length, 0);
    assert.equal(restored.pragma("integrity_check", { simple: true }), "ok");
  } finally {
    backup?.close();
    restored?.close();
    source.close();
    await rm(directory, { recursive: true, force: true });
  }
});
