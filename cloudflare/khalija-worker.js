// KHALIJA ONLY: independent API Worker entrypoint.
// This file is deliberately separate from the shared Denta worker.js.
// It accepts only the dedicated KHALIJA_DB binding; no fallback database exists.
import { createKhalijaAuthApi } from "./d1/khalija/auth-api.js";

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  }
});

const allowedOrigins = env => String(env.KHALIJA_CUSTOMER_ORIGINS || "")
  .split(",").map(value => value.trim()).filter(Boolean);

function withCors(response, origin) {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/khalija/")) {
      return json({ error: "not_found" }, 404);
    }

    const origin = request.headers.get("origin");
    const allowed = allowedOrigins(env);
    if (origin && origin !== url.origin && !allowed.includes(origin)) {
      return json({ error: "origin_not_allowed" }, 403);
    }
    if (request.method === "OPTIONS") {
      if (!origin || (origin !== url.origin && !allowed.includes(origin))) return json({ error: "origin_not_allowed" }, 403);
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "accept",
          "access-control-max-age": "600",
          "vary": "Origin"
        }
      });
    }
    if (origin && origin !== url.origin && request.method !== "GET") {
      return withCors(json({ error: "cross_origin_method_not_allowed" }, 405), origin);
    }

    if (url.pathname === "/api/khalija/health") {
      if (request.method !== "GET") {
        return json({ error: "method_not_allowed" }, 405);
      }
      if (!env.KHALIJA_DB || typeof env.KHALIJA_DB.prepare !== "function") {
        const response = json({ ok: false, service: "khalija-api", state: "database_not_bound" }, 503);
        return origin ? withCors(response, origin) : response;
      }
      try {
        await env.KHALIJA_DB.prepare("SELECT 1 AS ready").first();
        const response = json({ ok: true, service: "khalija-api", state: "database_reachable" });
        return origin ? withCors(response, origin) : response;
      } catch {
        const response = json({ ok: false, service: "khalija-api", state: "database_unavailable" }, 503);
        return origin ? withCors(response, origin) : response;
      }
    }

    const api = createKhalijaAuthApi({
      db: env.KHALIJA_DB || null,
      env,
      // SMS deliberately remains disabled. No Denta/Arianet credentials are read.
      sendOtp: undefined
    });
    const response = await api(request, env);
    return origin ? withCors(response, origin) : response;
  }
};
