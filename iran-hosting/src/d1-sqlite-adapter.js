// Khalija-only D1 compatibility adapter for a local SQLite database.
// This module is intentionally not wired to the Worker or any production service.
const STATEMENT_OWNER = new WeakMap();

function resultMeta(info) {
  return {
    success: true,
    meta: {
      changes: Number(info.changes),
      last_row_id: Number(info.lastInsertRowid ?? 0)
    }
  };
}

export function createD1SqliteAdapter(database, { busyTimeoutMs = 5000 } = {}) {
  if (!database || typeof database.prepare !== "function" ||
      typeof database.transaction !== "function" || typeof database.pragma !== "function") {
    throw new TypeError("A better-sqlite3 Database instance is required.");
  }
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 60000) {
    throw new RangeError("busyTimeoutMs must be an integer from 0 to 60000.");
  }

  // SQLite foreign-key enforcement is connection-local and must be enabled
  // before application statements are executed.
  database.pragma("foreign_keys = ON");
  database.pragma(`busy_timeout = ${busyTimeoutMs}`);

  function makeStatement(sql, values = []) {
    if (typeof sql !== "string" || !sql.trim()) throw new TypeError("SQL must be a non-empty string.");
    const prepared = database.prepare(sql);
    const statement = {
      bind(...nextValues) {
        return makeStatement(sql, nextValues);
      },
      async first(columnName) {
        const row = prepared.get(...values);
        if (row === undefined) return null;
        if (columnName === undefined) return row;
        return Object.prototype.hasOwnProperty.call(row, columnName) ? row[columnName] : null;
      },
      async all() {
        return { results: prepared.all(...values) };
      },
      async run() {
        return resultMeta(prepared.run(...values));
      }
    };
    STATEMENT_OWNER.set(statement, { database, execute: () => resultMeta(prepared.run(...values)) });
    return statement;
  }

  return Object.freeze({
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      if (!Array.isArray(statements)) throw new TypeError("batch expects an array of prepared statements.");
      const operations = statements.map(statement => {
        const entry = statement && STATEMENT_OWNER.get(statement);
        if (!entry || entry.database !== database) {
          throw new TypeError("Every batch statement must belong to this database adapter.");
        }
        return entry.execute;
      });
      // D1 batch is atomic. BEGIN IMMEDIATE obtains the SQLite write lock before
      // executing the first mutation, preventing two writers from consuming the
      // same final capacity on a single SQLite database.
      const execute = database.transaction(() => operations.map(operation => operation()));
      return execute.immediate();
    }
  });
}
