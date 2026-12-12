// Khalija-only verified SQLite backup helper. No scheduler or retention policy is configured.
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export async function createVerifiedBackup(database, destination, DatabaseConstructor) {
  if (!database || typeof database.backup !== "function" || typeof database.name !== "string") {
    throw new TypeError("An open better-sqlite3 Database instance is required.");
  }
  if (typeof destination !== "string" || !destination.trim() ||
      typeof DatabaseConstructor !== "function") {
    throw new TypeError("A destination path and better-sqlite3 constructor are required.");
  }

  const target = resolve(destination);
  if (database.name !== ":memory:" && resolve(database.name) === target) {
    throw new Error("Backup destination must differ from the live database file.");
  }
  await mkdir(dirname(target), { recursive: true });
  await database.backup(target);

  let verification;
  try {
    verification = new DatabaseConstructor(target, { readonly: true, fileMustExist: true });
    const row = verification.pragma("integrity_check", { simple: true });
    if (row !== "ok") throw new Error("SQLite backup integrity check failed.");
    return { path: target, integrity: row };
  } finally {
    verification?.close();
  }
}
