// Explicit opt-in local/server bootstrap for Khalija only.
// Requires Node 22+, a dedicated database path, and explicit migration approval.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { applyMigrations } from "./migration-runner.js";
import { createD1SqliteAdapter } from "./d1-sqlite-adapter.js";
import { createKhalijaAuthApi } from "../../cloudflare/d1/khalija/auth-api.js";
import { createKhalijaNodeServer } from "./server.js";

const here = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(here, "../..");
const databasePath = process.env.KHALIJA_DATABASE_PATH;
const port = Number(process.env.PORT || 8788);
const host = process.env.HOST || "127.0.0.1";

if (typeof databasePath !== "string" || !isAbsolute(databasePath) ||
    !resolve(databasePath).toLowerCase().includes("khalija")) {
  throw new Error("Set KHALIJA_DATABASE_PATH to a dedicated Khalija SQLite file.");
}
if (process.env.KHALIJA_ALLOW_MIGRATIONS !== "1") {
  throw new Error("Set KHALIJA_ALLOW_MIGRATIONS=1 only after approving this isolated test database migration.");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT.");
await mkdir(dirname(resolve(databasePath)), { recursive: true });

const db = new Database(resolve(databasePath));
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");
try {
  const schema = await readFile(resolve(repositoryRoot, "cloudflare/d1/khalija/0001_initial_schema.sql"), "utf8");
  applyMigrations(db, [{ name: "0001_initial_schema.sql", sql: schema }]);
  const khalijaDb = createD1SqliteAdapter(db);
  const api = createKhalijaAuthApi({
    db: khalijaDb,
    env: { KHALIJA_OTP_HMAC_SECRET: process.env.KHALIJA_OTP_HMAC_SECRET || "" },
    // SMS intentionally remains disabled; no Arianet/Denta credentials are read.
    sendOtp: undefined
  });
  const server = createKhalijaNodeServer({
    api,
    staticDir: resolve(repositoryRoot, "public-khalija")
  });
  server.listen(port, host, () => {
    process.stdout.write("Khalija isolated Node host listening on " + host + ":" + port + "\\n");
  });
  const shutdown = () => server.close(() => { db.close(); process.exit(0); });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  db.close();
  throw error;
}
