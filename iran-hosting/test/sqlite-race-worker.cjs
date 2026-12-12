const { parentPort, workerData } = require("node:worker_threads");
const Database = require("better-sqlite3");

let db;
try {
  db = new Database(workerData.file);
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  parentPort.postMessage({ type: "ready" });
  Atomics.wait(new Int32Array(workerData.gate), 0, 0);
  try {
    db.prepare(workerData.sql).run(...workerData.params);
    parentPort.postMessage({ type: "result", result: { status: "fulfilled" } });
  } catch (error) {
    parentPort.postMessage({
      type: "result",
      result: { status: "rejected", reason: error.message, code: error.code || null }
    });
  }
} catch (error) {
  parentPort.postMessage({ type: "error", error: error.message });
} finally {
  if (db && db.open) db.close();
}
