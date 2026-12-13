// Khalija-only SQLite migration runner for an Iranian Node.js host.
// Not wired to a server, Worker, or production database.
import { createHash } from "node:crypto";

const VERSION_PATTERN = /^[0-9]{4,}_[a-z0-9][a-z0-9_-]*\.sql$/;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function applyMigrations(database, migrations) {
  if (!database || typeof database.prepare !== "function" ||
      typeof database.exec !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A better-sqlite3 Database instance is required.");
  }
  if (!Array.isArray(migrations)) throw new TypeError("migrations must be an array.");

  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  for (const item of sorted) {
    if (!item || typeof item.name !== "string" || !VERSION_PATTERN.test(item.name) ||
        typeof item.sql !== "string" || !item.sql.trim()) {
      throw new TypeError("Each migration needs a numbered .sql name and non-empty SQL.");
    }
    if (seen.has(item.name)) throw new Error(`Duplicate migration: ${item.name}`);
    seen.add(item.name);
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS khalija_schema_migrations (
      name TEXT PRIMARY KEY NOT NULL,
      sha256 TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `);

  const read = database.prepare(
    "SELECT sha256 FROM khalija_schema_migrations WHERE name = ?"
  );
  const record = database.prepare(
    "INSERT INTO khalija_schema_migrations (name, sha256) VALUES (?, ?)"
  );
  const applyOne = database.transaction((item, digest) => {
    database.exec(item.sql);
    record.run(item.name, digest);
  });

  const applied = [];
  const unchanged = [];
  for (const item of sorted) {
    const digest = sha256(item.sql);
    const existing = read.get(item.name);
    if (existing) {
      if (existing.sha256 !== digest) {
        throw new Error(`Applied migration was modified: ${item.name}`);
      }
      unchanged.push(item.name);
      continue;
    }
    applyOne.immediate(item, digest);
    applied.push(item.name);
  }
  return { applied, unchanged };
}


/**
 * Verify that every required migration is already applied and unchanged.
 * Unlike applyMigrations, this never creates tables or writes to the database.
 */
export function verifyMigrations(database, migrations) {
  if (!database || typeof database.prepare !== "function" ||
      typeof database.exec !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A better-sqlite3 Database instance is required.");
  }
  if (!Array.isArray(migrations)) throw new TypeError("migrations must be an array.");

  const sorted = [...migrations].sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  for (const item of sorted) {
    if (!item || typeof item.name !== "string" || !VERSION_PATTERN.test(item.name) ||
        typeof item.sql !== "string" || !item.sql.trim()) {
      throw new TypeError("Each migration needs a numbered .sql name and non-empty SQL.");
    }
    if (seen.has(item.name)) throw new Error(`Duplicate migration: ${item.name}`);
    seen.add(item.name);
  }

  const table = database.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'khalija_schema_migrations'"
  ).get();
  if (!table) throw new Error("Khalija database is not initialized; approve and run the initial migration first.");

  const read = database.prepare(
    "SELECT sha256 FROM khalija_schema_migrations WHERE name = ?"
  );
  const verified = [];
  for (const item of sorted) {
    const existing = read.get(item.name);
    if (!existing) throw new Error(`Required migration has not been applied: ${item.name}`);
    if (existing.sha256 !== sha256(item.sql)) {
      throw new Error(`Applied migration was modified: ${item.name}`);
    }
    verified.push(item.name);
  }
  return { verified };
}
