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
