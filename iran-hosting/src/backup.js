// Khalija-only verified SQLite backup helpers. No scheduler is configured.
import { mkdir, readdir, lstat, unlink } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";

const BACKUP_NAME = /^khalija-backup-\\d{8}T\\d{6}Z\\.sqlite$/;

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

/**
 * Retain the newest matching Khalija backup files in one dedicated directory.
 * Only regular files with the exact generated filename format are eligible.
 * Symlinks, unrelated files, and explicitly protected paths are never removed.
 */
export async function pruneKhalijaBackups(directory, { keepLast = 7, protectedPaths = [] } = {}) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("A dedicated backup directory is required.");
  }
  if (!Number.isSafeInteger(keepLast) || keepLast < 1) {
    throw new RangeError("keepLast must be a positive safe integer.");
  }
  if (!Array.isArray(protectedPaths) || protectedPaths.some(path => typeof path !== "string")) {
    throw new TypeError("protectedPaths must be an array of paths.");
  }

  const root = resolve(directory);
  const protectedSet = new Set(protectedPaths.map(path => resolve(path)));
  const entries = await readdir(root, { withFileTypes: true });
  const candidates = [];

  for (const entry of entries) {
    if (!BACKUP_NAME.test(entry.name)) continue;
    const fullPath = join(root, entry.name);
    const info = await lstat(fullPath);
    if (!info.isFile() || info.isSymbolicLink()) continue;
    if (protectedSet.has(resolve(fullPath))) {
      throw new Error("A protected database path matches the Khalija backup filename pattern.");
    }
    candidates.push({ path: fullPath, name: entry.name });
  }

  candidates.sort((a, b) => b.name.localeCompare(a.name));
  const removed = [];
  for (const candidate of candidates.slice(keepLast)) {
    await unlink(candidate.path);
    removed.push(candidate.path);
  }
  return {
    kept: candidates.slice(0, keepLast).map(item => item.path),
    removed,
  };
}


/**
 * Explicit one-shot backup operation: create and verify first, then prune old
 * generated backups. This function does not schedule itself.
 */
export async function createAndRotateKhalijaBackup(database, backupDirectory, DatabaseConstructor, {
  keepLast = 7,
  now = new Date(),
} = {}) {
  if (!database || typeof database.name !== "string" || database.name === ":memory:") {
    throw new TypeError("A persistent Khalija database file is required.");
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("now must be a valid Date.");
  }
  if (!Number.isSafeInteger(keepLast) || keepLast < 1) {
    throw new RangeError("keepLast must be a positive safe integer.");
  }

  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\\.\\d{3}Z$/, "Z");
  const destination = join(resolve(backupDirectory), `khalija-backup-${stamp}.sqlite`);
  const backup = await createVerifiedBackup(database, destination, DatabaseConstructor);
  const retention = await pruneKhalijaBackups(backupDirectory, {
    keepLast,
    protectedPaths: [database.name],
  });
  return { ...backup, kept: retention.kept, removed: retention.removed };
}
