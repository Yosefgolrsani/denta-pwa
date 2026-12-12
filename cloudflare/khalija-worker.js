// KHALIJA ONLY: independent API Worker entrypoint.
// This file is deliberately separate from the shared Denta worker.js.
// It accepts only the dedicated KHALIJA_DB binding; no fallback database exists.
import { createKhalijaAuthApi } from "./d1/khalija/auth-api.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/khalija/")) {
      return json({ error: "not_found" }, 404);
    }

    if (url.pathname === "/api/khalija/health") {
      if (request.method !== "GET") {
        return json({ error: "method_not_allowed" }, 405);
      }
      if (!env.KHALIJA_DB || typeof env.KHALIJA_DB.prepare !== "function") {
        return json({ ok: false, service: "khalija-api", state: "database_not_bound" }, 503);
      }
      try {
        await env.KHALIJA_DB.prepare("SELECT 1 AS ready").first();
        return json({ ok: true, service: "khalija-api", state: "database_reachable" });
      } catch {
        return json({ ok: false, service: "khalija-api", state: "database_unavailable" }, 503);
      }
    }

    const api = createKhalijaAuthApi({
      db: env.KHALIJA_DB || null,
      env,
      // SMS deliberately remains disabled. No Denta/Arianet credentials are read.
      sendOtp: undefined
    });
    return api(request, env);
  }
};
