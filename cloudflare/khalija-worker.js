// KHALIJA ONLY: isolated full-stack Worker for Khalija static assets and D1 API.
// This entrypoint never imports or falls back to the Denta Worker or database.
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

    // Static assets are served only from the dedicated public-khalija directory.
    // Cloudflare normally serves them directly; this fallback supports local tests.
    if (!url.pathname.startsWith("/api/khalija/")) {
      if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
        return env.ASSETS.fetch(request);
      }
      return json({ error: "not_found" }, 404);
    }

    if (!env.KHALIJA_DB || typeof env.KHALIJA_DB.prepare !== "function") {
      return json({ error: "database_not_bound", service: "khalija-api" }, 503);
    }

    if (url.pathname === "/api/khalija/health" && request.method === "GET") {
      try {
        await env.KHALIJA_DB.prepare("SELECT 1 AS ready").first();
        return json({ ok: true, service: "khalija-api", state: "database_reachable" });
      } catch {
        return json({ ok: false, service: "khalija-api", state: "database_unavailable" }, 503);
      }
    }

    const api = createKhalijaAuthApi({
      db: env.KHALIJA_DB,
      env,
      // SMS remains disabled until its isolated provider and abuse controls are approved.
      sendOtp: undefined
    });
    return api(request, env);
  }
};
